import {
  type ApplicationAICredentialSource,
  createWorkloadIdentityFederationCredentialSource,
} from '@archimancy/runtime-ai';
import { awsStsIdentityTokenSource } from '@archimancy/runtime-aws';
import type {
  AnyModel,
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  AuthResult,
  Context,
  Model,
  Models,
  ModelsApiStreamOptions,
  ModelsRequestTransforms,
  ModelsSimpleStreamOptions,
  ProviderHeaders,
} from '@earendil-works/pi-ai';
import {
  createAssistantMessageEventStream,
  createModels,
  createProvider,
} from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import type { PiCredentialInfo, PiCredentialSource, PiProviderCredential } from '@rivet-dev/pi';
import type { PiWorkbenchFederationConfig } from '../types.js';

const anthropicStaticKeyEnvVar = 'ANTHROPIC_API_KEY';
const anthropicAllowedHost = 'api.anthropic.com';
const defaultAnthropicBaseUrl = 'https://api.anthropic.com';
const anthropicOauthBetaHeader = 'oauth-2025-04-20';
const defaultTokenLifetimeMs = 10 * 60_000;
const minimumPiOauthValidityMs = 6 * 60_000;

export class AnthropicStaticKeyRefusedError extends Error {
  readonly code = 'ANTHROPIC_STATIC_KEY_REFUSED';

  constructor() {
    super(
      `Pi workbench refuses to start or call models while ${anthropicStaticKeyEnvVar} is set; `
      + 'use workload identity federation instead of a static API key.',
    );
    this.name = 'AnthropicStaticKeyRefusedError';
  }
}

export class AnthropicOriginRefusedError extends Error {
  readonly code = 'ANTHROPIC_ORIGIN_REFUSED';

  constructor(detail: string) {
    super(
      `Pi workbench refused an outbound Anthropic URL: ${detail}. `
      + 'Only https://api.anthropic.com/v1/* endpoints are permitted.',
    );
    this.name = 'AnthropicOriginRefusedError';
  }
}

/**
 * Hard startup and per-call refusal whenever a static `ANTHROPIC_API_KEY` is present
 * in the runtime environment. Static keys would silently shadow federated tokens.
 */
export function assertNoStaticAnthropicApiKey(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const value = environment[anthropicStaticKeyEnvVar];
  if (typeof value === 'string' && value.trim().length > 0) {
    throw new AnthropicStaticKeyRefusedError();
  }
}

/**
 * Enforces the strict `https://api.anthropic.com/v1/*` origin and path boundary
 * for all outbound Anthropic API requests.
 */
export function assertStrictAnthropicUrl(urlValue: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlValue);
  } catch {
    throw new AnthropicOriginRefusedError('URL is not a valid absolute URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new AnthropicOriginRefusedError(`protocol ${parsed.protocol} is not https:`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new AnthropicOriginRefusedError('embedded credentials are forbidden');
  }
  if (parsed.hostname.toLowerCase() !== anthropicAllowedHost) {
    throw new AnthropicOriginRefusedError(`host ${parsed.hostname} is not ${anthropicAllowedHost}`);
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new AnthropicOriginRefusedError(`port ${parsed.port} is not 443`);
  }
  const path = parsed.pathname;
  if (path !== '/' && path !== '/v1' && !path.startsWith('/v1/')) {
    throw new AnthropicOriginRefusedError(`path ${path} is outside /v1/*`);
  }
  return parsed;
}

export interface FederatedAnthropicRuntime {
  readonly providerId: string;
  readonly anthropicBaseUrl: string;
  readonly credentialSource: ApplicationAICredentialSource;
  readonly piCredentialSource: PiCredentialSource;
  readonly fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  assertReady(): void;
  acquireBearerToken(): Promise<{ readonly token: string; readonly expiresAt: number }>;
  wrapModels(models: Models): Models;
}

/**
 * Composes `@archimancy/runtime-aws` (`awsStsIdentityTokenSource`) and
 * `@archimancy/runtime-ai` (`createWorkloadIdentityFederationCredentialSource`)
 * into a memory-only `@rivet-dev/pi` credential source.
 *
 * Security invariants:
 * - Refuses immediately at construction and on every credential read if `ANTHROPIC_API_KEY` is set.
 * - Enforces `https://api.anthropic.com/v1/*` on outbound Anthropic requests.
 * - Never writes bearer tokens or STS assertions to SQLite, actor state, logs, or error messages.
 */
export function createFederatedAnthropicExtension(
  config: PiWorkbenchFederationConfig,
): FederatedAnthropicRuntime {
  const environment = config.environment ?? process.env;
  const now = config.now ?? Date.now;
  const providerId = config.providerId ?? 'anthropic';
  const anthropicBaseUrl = assertStrictAnthropicUrl(
    config.anthropicBaseUrl ?? defaultAnthropicBaseUrl,
  ).origin;
  const tokenLifetimeMs = Math.max(
    config.tokenLifetimeMs ?? defaultTokenLifetimeMs,
    minimumPiOauthValidityMs,
  );

  assertNoStaticAnthropicApiKey(environment);

  const credentialSource = resolveCredentialSource(config, environment, now);

  const assertReady = (): void => {
    assertNoStaticAnthropicApiKey(environment);
  };

  const acquireBearerToken = async (): Promise<{ readonly token: string; readonly expiresAt: number }> => {
    assertReady();
    const token = await credentialSource.credential();
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new Error('Federated Anthropic credential source returned an empty bearer token.');
    }
    return {
      token,
      expiresAt: now() + tokenLifetimeMs,
    };
  };

  const readCredential = async (requestedProviderId: string): Promise<PiProviderCredential | undefined> => {
    assertReady();
    if (requestedProviderId !== providerId) return undefined;
    const { token, expiresAt } = await acquireBearerToken();
    return {
      type: 'oauth',
      access: token,
      expires: expiresAt,
    };
  };

  const piCredentialSource: PiCredentialSource = {
    async list(): Promise<PiCredentialInfo[]> {
      assertReady();
      return [{ providerId, type: 'oauth' }];
    },
    async read(requestedProviderId: string): Promise<PiProviderCredential | undefined> {
      return readCredential(requestedProviderId);
    },
    async refresh(requestedProviderId: string): Promise<PiProviderCredential | undefined> {
      return readCredential(requestedProviderId);
    },
  };

  const guardedFetch = createFederatedAnthropicFetch(config.fetch);

  const wrapModels = (models: Models): Models => wrapModelsWithFederatedAuth(models, {
    providerId,
    assertReady,
    acquireBearerToken,
    now,
  });

  return Object.freeze({
    providerId,
    anthropicBaseUrl,
    credentialSource,
    piCredentialSource,
    fetch: guardedFetch,
    assertReady,
    acquireBearerToken,
    wrapModels,
  });
}

/**
 * Builds the default federated Anthropic `Models` collection for `createArchimancyPiWorkbenchActor`
 * when callers omit `options.models`.
 *
 * Resolves header-owned auth (`apiKey` omitted / `null` in the Anthropic SDK, with
 * `anthropic-beta: oauth-2025-04-20`), so `wrapModels` injects `Authorization: Bearer <token>`
 * per request without ever sending `x-api-key` or reading `ANTHROPIC_API_KEY`.
 */
export function createDefaultFederatedAnthropicModels(options?: {
  readonly providerId?: string;
  readonly anthropicBaseUrl?: string;
}): Models {
  const providerId = options?.providerId ?? 'anthropic';
  const baseUrl = assertStrictAnthropicUrl(
    options?.anthropicBaseUrl ?? defaultAnthropicBaseUrl,
  ).origin;
  const models = createModels();
  models.setProvider(
    createProvider({
      id: providerId,
      name: 'Anthropic',
      baseUrl,
      models: Object.values(ANTHROPIC_MODELS),
      api: anthropicMessagesApi(),
      auth: {
        apiKey: {
          name: 'Anthropic Workload Identity Federation',
          resolve: async () => ({
            auth: {
              headers: {
                'anthropic-beta': anthropicOauthBetaHeader,
              },
            },
            source: 'workload-identity-federation',
          }),
        },
      },
    }),
  );
  return models;
}

/**
 * Fetch wrapper enforcing `https://api.anthropic.com/v1/*` on every outbound Anthropic request.
 */
export function createFederatedAnthropicFetch(
  baseFetch: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const checked = assertStrictAnthropicUrl(rawUrl);
    return baseFetch(checked.toString(), init);
  };
}

function resolveCredentialSource(
  config: PiWorkbenchFederationConfig,
  environment: Readonly<Record<string, string | undefined>>,
  now: () => number,
): ApplicationAICredentialSource {
  if (config.credentialSource) {
    return config.credentialSource;
  }
  if (!config.federation) {
    throw new Error(
      'Pi workbench federated Anthropic extension requires either `credentialSource` or `federation` config.',
    );
  }
  const identityToken = config.identityToken
    ?? awsStsIdentityTokenSource({
      ...config.awsSts,
      environment,
      now,
    });
  const shadowing = new Set<string>([
    anthropicStaticKeyEnvVar,
    ...(config.federation.shadowingEnvironment ?? []),
  ]);
  return createWorkloadIdentityFederationCredentialSource(
    {
      ...config.federation,
      shadowingEnvironment: [...shadowing],
    },
    {
      identityToken,
      environment,
      now,
      ...(config.fetch ? { fetch: config.fetch } : {}),
    },
  );
}

function wrapModelsWithFederatedAuth(
  models: Models,
  auth: {
    readonly providerId: string;
    readonly assertReady: () => void;
    readonly acquireBearerToken: () => Promise<{ readonly token: string; readonly expiresAt: number }>;
    readonly now: () => number;
  },
): Models {
  const buildTransformHeaders = (
    model: Model<Api>,
    existingTransform: ModelsRequestTransforms['transformHeaders'],
  ): NonNullable<ModelsRequestTransforms['transformHeaders']> => async (
    headers: ProviderHeaders,
  ): Promise<ProviderHeaders> => {
    auth.assertReady();
    const baseHeaders = existingTransform ? await existingTransform(headers) : headers;
    if (model.provider !== auth.providerId) return baseHeaders;
    const { token } = await auth.acquireBearerToken();
    const existingBetaKey = Object.keys(baseHeaders).find(
      (key) => key.toLowerCase() === 'anthropic-beta',
    );
    const existingBeta = existingBetaKey ? baseHeaders[existingBetaKey] : undefined;
    const betaValue = typeof existingBeta === 'string' && existingBeta.trim().length > 0
      ? existingBeta.split(',').map((entry) => entry.trim()).includes(anthropicOauthBetaHeader)
        ? existingBeta
        : `${existingBeta},${anthropicOauthBetaHeader}`
      : anthropicOauthBetaHeader;
    const nextHeaders: Record<string, string | null> = { ...baseHeaders };
    if (existingBetaKey && existingBetaKey !== 'anthropic-beta') {
      delete nextHeaders[existingBetaKey];
    }
    nextHeaders['anthropic-beta'] = betaValue;
    nextHeaders.authorization = `Bearer ${token}`;
    return nextHeaders;
  };

  function getAuth(
    providerId: string,
    overrides?: Parameters<Models['getAuth']>[1],
  ): Promise<AuthResult | undefined>;
  function getAuth(
    model: AnyModel,
    overrides?: Parameters<Models['getAuth']>[1],
  ): Promise<AuthResult | undefined>;
  function getAuth(
    target: string | AnyModel,
    overrides?: Parameters<Models['getAuth']>[1],
  ): Promise<AuthResult | undefined> {
    auth.assertReady();
    if (typeof target === 'string') return models.getAuth(target, overrides);
    return models.getAuth(target, overrides);
  }

  const guardStream = (
    model: Model<Api>,
    invoke: () => AssistantMessageEventStream,
  ): AssistantMessageEventStream => {
    const wrapped = createAssistantMessageEventStream();
    void (async () => {
      try {
        auth.assertReady();
        if (model.provider === auth.providerId) {
          await auth.acquireBearerToken();
        }
        const inner = invoke();
        for await (const event of inner) {
          wrapped.push(event);
        }
        const finalMessage = await inner.result();
        wrapped.end(finalMessage);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failed = errorAssistantMessage(model, message, auth.now());
        wrapped.push({ type: 'error', reason: 'error', error: failed });
        wrapped.end(failed);
      }
    })();
    return wrapped;
  };

  return {
    getProviders: () => models.getProviders(),
    getProvider: (id) => models.getProvider(id),
    getModels: (provider) => models.getModels(provider),
    getModel: (provider, id) => models.getModel(provider, id),
    getModelsOfType: (type, provider) => models.getModelsOfType(type, provider),
    getModelOfType: (type, provider, id) => models.getModelOfType(type, provider, id),
    getAllModels: (provider) => models.getAllModels(provider),
    refresh: (options) => models.refresh(options),
    checkAuth: (providerId, options) => models.checkAuth(providerId, options),
    getAvailable: (providerId, options) => models.getAvailable(providerId, options),
    getAvailableOfType: (type, providerId, options) => models.getAvailableOfType(type, providerId, options),
    getAllAvailable: (providerId, options) => models.getAllAvailable(providerId, options),
    getAuth,
    login: (providerId, type, interaction, options) => models.login(providerId, type, interaction, options),
    logout: (providerId, options) => models.logout(providerId, options),
    stream<TApi extends Api>(
      model: Model<TApi>,
      context: Context,
      options?: ModelsApiStreamOptions<TApi>,
    ): AssistantMessageEventStream {
      const nextOptions: ModelsApiStreamOptions<TApi> = Object.assign({}, options, {
        transformHeaders: buildTransformHeaders(model, options?.transformHeaders),
      });
      return guardStream(model, () => models.stream(model, context, nextOptions));
    },
    async complete<TApi extends Api>(
      model: Model<TApi>,
      context: Context,
      options?: ModelsApiStreamOptions<TApi>,
    ): Promise<AssistantMessage> {
      auth.assertReady();
      if (model.provider === auth.providerId) {
        await auth.acquireBearerToken();
      }
      const nextOptions: ModelsApiStreamOptions<TApi> = Object.assign({}, options, {
        transformHeaders: buildTransformHeaders(model, options?.transformHeaders),
      });
      return models.complete(model, context, nextOptions);
    },
    streamSimple(
      model: Model<Api>,
      context: Context,
      options?: ModelsSimpleStreamOptions,
    ): AssistantMessageEventStream {
      const nextOptions: ModelsSimpleStreamOptions = {
        ...options,
        transformHeaders: buildTransformHeaders(model, options?.transformHeaders),
      };
      return guardStream(model, () => models.streamSimple(model, context, nextOptions));
    },
    async completeSimple(
      model: Model<Api>,
      context: Context,
      options?: ModelsSimpleStreamOptions,
    ): Promise<AssistantMessage> {
      auth.assertReady();
      if (model.provider === auth.providerId) {
        await auth.acquireBearerToken();
      }
      const nextOptions: ModelsSimpleStreamOptions = {
        ...options,
        transformHeaders: buildTransformHeaders(model, options?.transformHeaders),
      };
      return models.completeSimple(model, context, nextOptions);
    },
    streamDeferred: (model, handle, options) => models.streamDeferred(model, handle, options),
    fetchDeferred: (model, handle, options) => models.fetchDeferred(model, handle, options),
    cancelDeferred: (model, handle, options) => models.cancelDeferred(model, handle, options),
    generateImages: (model, context, options) => models.generateImages(model, context, options),
    classify: (model, context, options) => models.classify(model, context, options),
  };
}

function errorAssistantMessage(
  model: Model<Api>,
  errorMessage: string,
  timestamp: number,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage,
    timestamp,
  };
}
