import {
  type ApplicationProviderPrivateCredentialReference,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
} from '@archimancy/archimancy';
import { ApplicationWebhookRefusalError, type ApplicationWebhookVerificationAnswer } from '@archimancy/core';
import {
  acceptsWebhookScheme,
  isWebhookRuntimeSecretReference,
  WebhookScheme,
  type WebhookRuntimeSecretReader,
  type WebhookRuntimeSecretReference,
  type WebhookSchemeRequest,
  type WebhookSchemeRuntimeV1,
  type WebhookSecretReference,
  type WebhookSecretSource,
  webhookDeliveryId,
  webhookHeader,
  webhookJson,
  webhookJsonObject,
  webhookSchemeImplementationMetadata,
  webhookSchemeName,
  webhookSecretCredential,
} from './contract.js';
import { assertHmacSignaturePolicy, type HmacSignatureFailure, type HmacSignaturePolicy, verifyHmacWebhookSignature, webhookHeaderName as headerName, webhookSecretEquals } from './hmac-signature.js';

/** Ownership verification for an HMAC-signed webhook. */
export type HmacWebhookVerification =
  /**
   * The provider sends the challenge in the query string (for example
   * `hub.challenge` or `challenge`) and expects it echoed as text. With
   * `verifyToken`, the request must also carry the configured token; with
   * `mode`, a fixed parameter value.
   */
  | {
    readonly kind: 'query-echo';
    readonly challenge: string;
    readonly mode?: { readonly parameter: string; readonly value: string };
    readonly verifyToken?: { readonly parameter: string; readonly secret: WebhookSecretReference };
  }
  /**
   * A signed POST whose JSON field `when.field` equals `when.value` carries
   * a challenge in field `challenge`, which is echoed after verification.
   * When `allowBeforeFirstSecret` is explicitly `true` with a `runtimeSecret`
   * keyset, pre-redemption challenges received before generation 1 exists are
   * echoed; once generation 1 is stored, every challenge requires valid HMAC.
   */
  | {
    readonly kind: 'signed-body-echo';
    readonly when: { readonly field: string; readonly value: string };
    readonly challenge: string;
    /** Optional JSON property name to wrap the echoed challenge as `{ [responseField]: challenge }` instead of plain text. */
    readonly responseField?: string;
    /** Opt-in pre-redemption challenge echo strictly before generation 1 of a runtimeSecret is stored. Defaults to `false`. */
    readonly allowBeforeFirstSecret?: boolean;
  };

export interface HmacWebhookSchemeOptions {
  /** The webhook's scheme name, as in `WebhookScheme.named(name)`. */
  readonly name: string;
  /** The shared signing secret: either a static Kubernetes Secret key or a dynamic `application.runtimeSecret(...)` keyset. */
  readonly secret: WebhookSecretSource;
  readonly signature: HmacSignaturePolicy;
  /** Where the provider's delivery identity is: a header, or a top-level body field. */
  readonly deliveryId: { readonly header: string } | { readonly field: string };
  readonly verification?: HmacWebhookVerification;
}

export type RuntimeSecretWebhookKeysetParameters = {
  readonly name: string;
  readonly keyIdHeader?: string;
  readonly secretField: string;
  readonly keyIdField: string;
  readonly secretPrefix?: string;
  readonly encoding: 'utf8' | 'base64' | 'base64url' | 'hex';
  readonly retainGenerations: number;
};

export interface RuntimeSecretWebhookKeysetOptions
  extends Omit<Partial<RuntimeSecretWebhookKeysetParameters>, 'name'> {
  /** Optional custom decoder hook (overrides `secretPrefix` and `encoding`). */
  readonly decodeSecret?: (raw: string, record: Readonly<Record<string, unknown>>) => Uint8Array;
  /** Optional secondary record-binding predicate evaluated inside the secret reader callback. */
  readonly match?: (
    record: Readonly<Record<string, unknown>>,
    metadata: { readonly generation: number; readonly keyId?: string },
  ) => boolean;
}

export interface RuntimeSecretWebhookKeyset {
  /**
   * Opens the matching generation (or walks retained generations during rotation overlap)
   * inside `reader.use` / `reader.useGeneration` so plaintext never escapes the callback.
   * Returns `'absent'` when no generation is stored or no retained generation matches `keyId`.
   */
  withSecret<TResult>(
    options: { readonly keyId?: string },
    check: (secret: Uint8Array, metadata: { readonly generation: number; readonly keyId?: string }) => TResult | Promise<TResult>,
  ): Promise<{ readonly matched: true; readonly result: TResult } | { readonly matched: false; readonly reason: 'absent' | 'key-mismatch' }>;
}

type HmacWebhookParameters = {
  readonly name: string;
  readonly signature: HmacSignaturePolicy;
  readonly deliveryId: { readonly header: string } | { readonly field: string };
  readonly kind: 'hmac-v1';
  readonly runtimeSecret?: RuntimeSecretWebhookKeysetParameters;
  readonly verification?: Exclude<HmacWebhookVerification, { readonly kind: 'query-echo' }>
    | (Omit<Extract<HmacWebhookVerification, { readonly kind: 'query-echo' }>, 'verifyToken'> & { readonly verifyTokenParameter?: string });
};

const field = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u;
const runtimeSecretLabel = /^[a-z][a-z0-9-]{0,62}$/u;
const validSecretEncodings = new Set(['utf8', 'base64', 'base64url', 'hex']);

function normalizeRuntimeSecretParameters(
  source: WebhookRuntimeSecretReference,
): RuntimeSecretWebhookKeysetParameters {
  const name = typeof source.runtimeSecret === 'string'
    ? source.runtimeSecret
    : source.runtimeSecret?.kind === 'applicationRuntimeSecret'
      ? source.runtimeSecret.name
      : '';
  if (!runtimeSecretLabel.test(name)) {
    throw new Error('Webhook scheme runtimeSecret must name a lowercase DNS label runtime secret.');
  }
  const secretField = source.secretField ?? 'secret';
  const keyIdField = source.keyIdField ?? 'keyId';
  const encoding = source.encoding ?? 'utf8';
  const retainGenerations = source.retainGenerations ?? 2;
  if (!field.test(secretField) || !field.test(keyIdField)) {
    throw new Error('Webhook scheme runtimeSecret secretField and keyIdField must be valid field identifiers.');
  }
  if (source.keyIdHeader !== undefined && !headerName.test(source.keyIdHeader)) {
    throw new Error('Webhook scheme runtimeSecret keyIdHeader must be a lowercase header name.');
  }
  if (!validSecretEncodings.has(encoding)) {
    throw new Error('Webhook scheme runtimeSecret encoding must be utf8, base64, base64url, or hex.');
  }
  if (source.secretPrefix !== undefined && !/^[\x21-\x7e]{1,32}$/u.test(source.secretPrefix)) {
    throw new Error('Webhook scheme runtimeSecret secretPrefix must be 1 to 32 printable ASCII characters.');
  }
  if (!Number.isSafeInteger(retainGenerations) || retainGenerations < 1 || retainGenerations > 10) {
    throw new Error('Webhook scheme runtimeSecret retainGenerations must be an integer between 1 and 10.');
  }
  return {
    name,
    ...(source.keyIdHeader !== undefined ? { keyIdHeader: source.keyIdHeader } : {}),
    secretField,
    keyIdField,
    ...(source.secretPrefix !== undefined ? { secretPrefix: source.secretPrefix } : {}),
    encoding,
    retainGenerations,
  };
}

function hmacParameters(options: HmacWebhookSchemeOptions): HmacWebhookParameters {
  const signature = assertHmacSignaturePolicy(options.signature);
  const delivery = options.deliveryId;
  const deliveryValid = delivery && typeof delivery === 'object' && Object.keys(delivery).length === 1
    && ('header' in delivery ? headerName.test(delivery.header) : 'field' in delivery && field.test(delivery.field));
  const verification = options.verification;
  const verificationValid = verification === undefined
    || (verification.kind === 'query-echo' && field.test(verification.challenge)
      && (verification.mode === undefined || (field.test(verification.mode.parameter) && /^[\x21-\x7e]{1,64}$/u.test(verification.mode.value)))
      && (verification.verifyToken === undefined || field.test(verification.verifyToken.parameter)))
    || (verification.kind === 'signed-body-echo' && field.test(verification.challenge)
      && field.test(verification.when.field) && /^[\x21-\x7e]{1,64}$/u.test(verification.when.value)
      && (verification.responseField === undefined || field.test(verification.responseField)));
  if (!deliveryValid || !verificationValid) {
    throw new Error('An HMAC webhook scheme needs a delivery-id header or field and a supported verification.');
  }
  const runtimeSecret = isWebhookRuntimeSecretReference(options.secret)
    ? normalizeRuntimeSecretParameters(options.secret)
    : undefined;
  return {
    kind: 'hmac-v1',
    name: webhookSchemeName(options.name),
    signature: {
      ...signature,
      ...(signature.timestamp ? { timestamp: { ...signature.timestamp } } : {}),
      ...(signature.canonicalParts ? { canonicalParts: signature.canonicalParts.map((part) => ({ ...part })) } : {}),
    },
    deliveryId: 'header' in delivery ? { header: delivery.header } : { field: delivery.field },
    ...(runtimeSecret ? { runtimeSecret } : {}),
    ...(verification?.kind === 'query-echo' ? { verification: {
      kind: 'query-echo', challenge: verification.challenge,
      ...(verification.mode ? { mode: { ...verification.mode } } : {}),
      ...(verification.verifyToken ? { verifyTokenParameter: verification.verifyToken.parameter } : {}),
    } } : verification ? { verification: {
      kind: verification.kind,
      when: { ...verification.when },
      challenge: verification.challenge,
      ...(verification.responseField !== undefined ? { responseField: verification.responseField } : {}),
      ...(verification.allowBeforeFirstSecret === true ? { allowBeforeFirstSecret: true } : {}),
    } } : {}),
  };
}

/**
 * A webhook signed with a shared secret: HMAC-SHA1/256/512 in hex or base64,
 * optionally over a signed timestamp within a tolerance window, with an
 * optional query or signed-body challenge echo. Supports both static
 * Kubernetes Secrets and dynamic `application.runtimeSecret(...)` rotated keysets.
 */
export function hmacWebhookScheme(options: HmacWebhookSchemeOptions) {
  const parameters = hmacParameters(options);
  const token = WebhookScheme.named(parameters.name);
  const credentials: Record<string, ApplicationProviderPrivateCredentialReference> = {
    ...(isWebhookRuntimeSecretReference(options.secret)
      ? {}
      : { secret: webhookSecretCredential(options.secret, `${parameters.name} secret`) }),
    ...(options.verification?.kind === 'query-echo' && options.verification.verifyToken
      ? { verifyToken: webhookSecretCredential(options.verification.verifyToken.secret, `${parameters.name} verify token`) }
      : {}),
  };
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/webhook-schemes', export: 'hmacWebhookScheme', version: '0.1.0' },
    configuration: parameters,
    ...webhookSchemeImplementationMetadata,
    value: defineApplicationProviderRuntime(token, {
      implementation: 'hmac-v1',
      parameters,
      credentials,
      validate: acceptsWebhookScheme,
      construct: ({ parameters: selected, credentials: secrets, runtimeSecrets }) =>
        createHmacWebhookScheme(selected, secrets, undefined, runtimeSecrets),
    }),
  });
}

function runtimeSecretErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = Reflect.get(error, 'code');
  return typeof code === 'string' ? code : undefined;
}

function decodeWebhookSecretBytes(
  raw: string,
  encoding: 'utf8' | 'base64' | 'base64url' | 'hex',
  secretPrefix?: string,
): Uint8Array {
  let payload = raw;
  if (secretPrefix !== undefined) {
    if (!payload.startsWith(secretPrefix)) {
      throw new ApplicationWebhookRefusalError('not-configured');
    }
    payload = payload.slice(secretPrefix.length);
  }
  if (payload.length === 0) throw new ApplicationWebhookRefusalError('not-configured');
  if (encoding === 'utf8') return new TextEncoder().encode(payload);
  if (encoding === 'hex') {
    if (payload.length % 2 !== 0 || !/^[0-9a-f]+$/iu.test(payload)) {
      throw new ApplicationWebhookRefusalError('not-configured');
    }
    return new Uint8Array(Buffer.from(payload, 'hex'));
  }
  const bytes = new Uint8Array(Buffer.from(payload, encoding));
  if (bytes.byteLength === 0) throw new ApplicationWebhookRefusalError('not-configured');
  return bytes;
}

/**
 * Wraps an Archimancy runtime secret reader as a rotation-aware webhook signing keyset.
 * Checks the current generation first, then up to `retainGenerations - 1` prior generations,
 * keeping plaintext strictly inside the reader callback.
 */
export function createRuntimeSecretWebhookKeyset(
  reader: WebhookRuntimeSecretReader,
  options: RuntimeSecretWebhookKeysetOptions = {},
): RuntimeSecretWebhookKeyset {
  const secretField = options.secretField ?? 'secret';
  const keyIdField = options.keyIdField ?? 'keyId';
  const secretPrefix = options.secretPrefix;
  const encoding = options.encoding ?? 'utf8';
  const retainGenerations = options.retainGenerations ?? 2;
  const customDecodeSecret = options.decodeSecret;
  const matchRecord = options.match;
  if (!field.test(secretField) || !field.test(keyIdField)) {
    throw new Error('Runtime secret webhook keyset requires valid secretField and keyIdField identifiers.');
  }
  if (secretPrefix !== undefined && !/^[\x21-\x7e]{1,32}$/u.test(secretPrefix)) {
    throw new Error('Runtime secret webhook keyset secretPrefix must be 1 to 32 printable ASCII characters.');
  }
  if (!validSecretEncodings.has(encoding)) {
    throw new Error('Runtime secret webhook keyset encoding must be utf8, base64, base64url, or hex.');
  }
  if (!Number.isSafeInteger(retainGenerations) || retainGenerations < 1 || retainGenerations > 10) {
    throw new Error('Runtime secret webhook keyset retainGenerations must be an integer between 1 and 10.');
  }

  const extractRecord = (
    value: Readonly<Record<string, unknown>>,
    generation: number,
    requestedKeyId: string | undefined,
  ): { readonly secret: Uint8Array; readonly keyId?: string } | undefined => {
    const rawKeyId = Reflect.get(value, keyIdField);
    const keyId = typeof rawKeyId === 'string' && rawKeyId.length > 0 ? rawKeyId : undefined;
    if (requestedKeyId !== undefined && keyId !== requestedKeyId) return undefined;
    if (matchRecord && !matchRecord(value, { generation, ...(keyId !== undefined ? { keyId } : {}) })) {
      return undefined;
    }
    const rawSecret = Reflect.get(value, secretField);
    if (typeof rawSecret !== 'string' || rawSecret.length === 0) return undefined;
    const secret = customDecodeSecret
      ? customDecodeSecret(rawSecret, value)
      : decodeWebhookSecretBytes(rawSecret, encoding, secretPrefix);
    if (secret.byteLength === 0) throw new ApplicationWebhookRefusalError('not-configured');
    return {
      secret,
      ...(keyId !== undefined ? { keyId } : {}),
    };
  };

  return Object.freeze({
    async withSecret<TResult>(
      request: { readonly keyId?: string },
      check: (secret: Uint8Array, metadata: { readonly generation: number; readonly keyId?: string }) => TResult | Promise<TResult>,
    ): Promise<{ readonly matched: true; readonly result: TResult } | { readonly matched: false; readonly reason: 'absent' | 'key-mismatch' }> {
      let current: { readonly matched: true; readonly result: TResult } | { readonly matched: false; readonly generation: number };
      try {
        current = await reader.use(async (value, { generation }) => {
          const extracted = extractRecord(value, generation, request.keyId);
          if (!extracted) return { matched: false as const, generation };
          const result = await check(extracted.secret, {
            generation,
            ...(extracted.keyId !== undefined ? { keyId: extracted.keyId } : {}),
          });
          return { matched: true as const, result };
        });
      } catch (error) {
        if (runtimeSecretErrorCode(error) === 'RUNTIME_SECRET_ABSENT') {
          return { matched: false, reason: 'absent' };
        }
        throw error;
      }
      if (current.matched) return current;
      const earliestGeneration = Math.max(1, current.generation - retainGenerations + 1);
      for (let generation = current.generation - 1; generation >= earliestGeneration; generation -= 1) {
        try {
          // biome-ignore lint/correctness/useHookAtTopLevel: Archimancy runtime secret reader method, not a React hook.
          const candidate = await reader.useGeneration(generation, async (value) => {
            const extracted = extractRecord(value, generation, request.keyId);
            if (!extracted) return { matched: false as const };
            const result = await check(extracted.secret, {
              generation,
              ...(extracted.keyId !== undefined ? { keyId: extracted.keyId } : {}),
            });
            return { matched: true as const, result };
          });
          if (candidate.matched) return candidate;
        } catch (error) {
          if (runtimeSecretErrorCode(error) === 'RUNTIME_SECRET_GENERATION_ABSENT') continue;
          throw error;
        }
      }
      return { matched: false, reason: 'key-mismatch' };
    },
  });
}

/** The constructed scheme; `now` and `runtimeSecrets` are injectable for tests. */
export function createHmacWebhookScheme(
  parameters: HmacWebhookParameters,
  secrets: Readonly<Record<string, string>>,
  now: () => Date = () => new Date(),
  runtimeSecrets?: Readonly<Record<string, WebhookRuntimeSecretReader>>,
): WebhookSchemeRuntimeV1 {
  const runtimeSecretConfig = parameters.runtimeSecret;
  const staticSecret = runtimeSecretConfig ? undefined : secrets.secret;
  const runtimeReader = runtimeSecretConfig ? runtimeSecrets?.[runtimeSecretConfig.name] : undefined;
  if (!runtimeSecretConfig && !staticSecret) throw new ApplicationWebhookRefusalError('not-configured');
  if (runtimeSecretConfig && !runtimeReader) throw new ApplicationWebhookRefusalError('not-configured');
  const keyset = runtimeSecretConfig && runtimeReader
    ? createRuntimeSecretWebhookKeyset(runtimeReader, runtimeSecretConfig)
    : undefined;

  const verifyWithRuntimeSecret = async (
    request: Pick<WebhookSchemeRequest, 'headers' | 'body'>,
  ): Promise<void> => {
    if (!runtimeSecretConfig || !runtimeReader || !keyset) {
      throw new ApplicationWebhookRefusalError('not-configured');
    }
    const at = now();
    if (runtimeSecretConfig.keyIdHeader) {
      const requestedKeyId = webhookHeader(request.headers, runtimeSecretConfig.keyIdHeader);
      if (!requestedKeyId) {
        throw new ApplicationWebhookRefusalError('authentication-failed', 'Missing signing key ID header.');
      }
      const outcome = await keyset.withSecret({ keyId: requestedKeyId }, (secretBytes) =>
        verifyHmacWebhookSignature(parameters.signature, secretBytes, request, at));
      if (!outcome.matched) {
        if (outcome.reason === 'absent') throw new ApplicationWebhookRefusalError('not-configured');
        throw new ApplicationWebhookRefusalError('authentication-failed', 'Unknown signing key ID.');
      }
      if (!outcome.result.ok) {
        throw new ApplicationWebhookRefusalError('authentication-failed', `Signature ${outcome.result.failure}.`);
      }
      return;
    }

    // Without a key-ID header, verify current generation first and fall back across retained generations on mismatch.
    let latestGeneration: number;
    let firstFailure: HmacSignatureFailure | undefined;
    try {
      const current = await runtimeReader.use(async (value, { generation }) => {
        const rawSecret = Reflect.get(value, runtimeSecretConfig.secretField);
        if (typeof rawSecret !== 'string' || rawSecret.length === 0) {
          throw new ApplicationWebhookRefusalError('not-configured');
        }
        const secretBytes = decodeWebhookSecretBytes(rawSecret, runtimeSecretConfig.encoding, runtimeSecretConfig.secretPrefix);
        return { generation, result: verifyHmacWebhookSignature(parameters.signature, secretBytes, request, at) };
      });
      if (current.result.ok) return;
      if (current.result.failure !== 'mismatch') {
        throw new ApplicationWebhookRefusalError('authentication-failed', `Signature ${current.result.failure}.`);
      }
      latestGeneration = current.generation;
      firstFailure = current.result.failure;
    } catch (error) {
      if (runtimeSecretErrorCode(error) === 'RUNTIME_SECRET_ABSENT') {
        throw new ApplicationWebhookRefusalError('not-configured');
      }
      throw error;
    }

    const earliestGeneration = Math.max(1, latestGeneration - runtimeSecretConfig.retainGenerations + 1);
    for (let generation = latestGeneration - 1; generation >= earliestGeneration; generation -= 1) {
      try {
        // biome-ignore lint/correctness/useHookAtTopLevel: Archimancy runtime secret reader method, not a React hook.
        const matched = await runtimeReader.useGeneration(generation, (value) => {
          const rawSecret = Reflect.get(value, runtimeSecretConfig.secretField);
          if (typeof rawSecret !== 'string' || rawSecret.length === 0) return false;
          const secretBytes = decodeWebhookSecretBytes(rawSecret, runtimeSecretConfig.encoding, runtimeSecretConfig.secretPrefix);
          return verifyHmacWebhookSignature(parameters.signature, secretBytes, request, at).ok;
        });
        if (matched) return;
      } catch (error) {
        if (runtimeSecretErrorCode(error) === 'RUNTIME_SECRET_GENERATION_ABSENT') continue;
        throw error;
      }
    }
    throw new ApplicationWebhookRefusalError('authentication-failed', `Signature ${firstFailure ?? 'mismatch'}.`);
  };

  const authenticateSignatureOnly = async (request: Pick<WebhookSchemeRequest, 'headers' | 'body'>) => {
    if (runtimeSecretConfig) {
      await verifyWithRuntimeSecret(request);
      return;
    }
    if (!staticSecret) throw new ApplicationWebhookRefusalError('not-configured');
    const result = verifyHmacWebhookSignature(parameters.signature, staticSecret, request, now());
    if (!result.ok) throw new ApplicationWebhookRefusalError('authentication-failed', `Signature ${result.failure}.`);
  };

  const authenticate = async (request: Pick<WebhookSchemeRequest, 'headers' | 'body'>) => {
    await authenticateSignatureOnly(request);
    const payload = webhookJson(request.body);
    const id = 'header' in parameters.deliveryId
      ? webhookHeader(request.headers, parameters.deliveryId.header)
      : payload && typeof payload === 'object' && !Array.isArray(payload) ? Reflect.get(payload, parameters.deliveryId.field) : undefined;
    return Object.freeze({ id: webhookDeliveryId(id), payload });
  };
  const verify = async (request: WebhookSchemeRequest): Promise<ApplicationWebhookVerificationAnswer | undefined> => {
    const verification = parameters.verification;
    if (!verification) return undefined;
    if (verification.kind === 'query-echo') {
      const challenge = request.query[verification.challenge];
      if (challenge === undefined) return undefined;
      if (!/^[\x21-\x7e]{1,1024}$/u.test(challenge)) throw new ApplicationWebhookRefusalError('verification-invalid');
      if (verification.mode && request.query[verification.mode.parameter] !== verification.mode.value) {
        throw new ApplicationWebhookRefusalError('verification-invalid');
      }
      if (verification.verifyTokenParameter) {
        const expected = secrets.verifyToken;
        const presented = request.query[verification.verifyTokenParameter];
        if (!expected) throw new ApplicationWebhookRefusalError('not-configured');
        if (presented === undefined || !webhookSecretEquals(presented, expected)) throw new ApplicationWebhookRefusalError('authentication-failed');
      }
      return { text: challenge };
    }
    if (request.method !== 'POST' || request.body.byteLength === 0) return undefined;
    let document: Readonly<Record<string, unknown>>;
    try {
      document = webhookJsonObject(request.body);
    } catch {
      return undefined;
    }
    if (document[verification.when.field] !== verification.when.value) return undefined;
    const challenge = document[verification.challenge];
    if (typeof challenge !== 'string' || !/^[\x21-\x7e]{1,1024}$/u.test(challenge)) {
      throw new ApplicationWebhookRefusalError('verification-invalid');
    }
    try {
      await authenticateSignatureOnly(request);
    } catch (error) {
      const canBypassPreRedemption = verification.allowBeforeFirstSecret === true
        && runtimeSecretConfig !== undefined
        && error instanceof ApplicationWebhookRefusalError
        && error.reason === 'not-configured';
      if (!canBypassPreRedemption) throw error;
    }
    return verification.responseField !== undefined
      ? { json: { [verification.responseField]: challenge } }
      : { text: challenge };
  };
  return Object.freeze({ scheme: 'hmac-v1', verify, authenticate });
}
