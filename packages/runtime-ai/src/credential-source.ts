/**
 * Credential sources for model backends. A source yields the bearer credential
 * for one model request; static secrets and refreshing federated tokens share
 * this one contract, so a client that accepts an async credential callable
 * (the OpenAI 6.x SDK `apiKey` function, for one) needs no other plumbing.
 *
 * Model-use safety and budgets are not credential concerns and live elsewhere.
 */

export interface ApplicationAICredentialSource {
  readonly kind: string;
  /** The bearer credential for the next request; refreshed by the source, never by the caller. */
  credential(): Promise<string>;
  /** Headers every request with this credential must also carry. */
  readonly requestHeaders?: Readonly<Record<string, string>>;
}

/** A minted identity assertion (for example a signed JWT) with its expiry in epoch milliseconds. */
export interface ApplicationIdentityToken {
  readonly token: string;
  readonly expiresAt: number;
}

/**
 * Where the workload's own identity assertion comes from. AWS STS, GCP
 * metadata and Kubernetes projected service-account tokens are interchangeable
 * implementations; the federation exchange does not know which one it has.
 */
export interface ApplicationIdentityTokenSource {
  readonly kind: string;
  mint(request: { readonly audience: string }): Promise<ApplicationIdentityToken>;
}

export function staticApplicationAICredentialSource(credential: string): ApplicationAICredentialSource {
  if (!credential) throw new Error('A static AI credential must be non-empty.');
  return { kind: 'static', credential: async () => credential };
}

export interface WorkloadIdentityFederationCredentialConfig {
  readonly tokenEndpoint: string;
  /** Audience the identity assertion is minted for. */
  readonly audience: string;
  readonly federationRuleId: string;
  readonly organizationId: string;
  readonly serviceAccountId: string;
  readonly workspaceId: string;
  /** Headers sent with every model request that uses the minted bearer token. */
  readonly requestHeaders?: Readonly<Record<string, string>>;
  /** Environment variables whose presence would shadow federation; the source refuses to run while any is set. */
  readonly shadowingEnvironment?: readonly string[];
}

export interface WorkloadIdentityFederationCredentialOptions {
  readonly identityToken: ApplicationIdentityTokenSource;
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly now?: () => number;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Refresh this long before expiry. Default 60 s. */
  readonly refreshSkewMs?: number;
  /** Lifetime assumed when the exchange omits `expires_in`. Default 600 s. */
  readonly defaultLifetimeSeconds?: number;
}

const jwtBearerGrant = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/**
 * Mints a short-lived bearer token from the workload's ambient identity
 * (RFC 7523 jwt-bearer exchange). One refresh runs at a time and concurrent
 * callers share it; a failed refresh is reported to every waiter and never
 * cached. Neither the assertion nor the access token is logged or put in an
 * error message.
 */
export function createWorkloadIdentityFederationCredentialSource(
  config: WorkloadIdentityFederationCredentialConfig,
  options: WorkloadIdentityFederationCredentialOptions,
): ApplicationAICredentialSource {
  for (const [field, value] of Object.entries({
    tokenEndpoint: config.tokenEndpoint,
    audience: config.audience,
    federationRuleId: config.federationRuleId,
    organizationId: config.organizationId,
    serviceAccountId: config.serviceAccountId,
    workspaceId: config.workspaceId,
  })) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`Workload identity federation requires a concrete ${field}.`);
    }
  }
  const endpoint = new URL(config.tokenEndpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    throw new Error('Workload identity federation token endpoint must be HTTPS without embedded credentials.');
  }
  const environment = options.environment ?? process.env;
  const now = options.now ?? Date.now;
  const send = options.fetch ?? fetch;
  const skew = options.refreshSkewMs ?? 60_000;
  const defaultLifetime = options.defaultLifetimeSeconds ?? 600;

  const refuseShadowing = (): void => {
    const shadowing = (config.shadowingEnvironment ?? []).filter((name) => environment[name]);
    if (shadowing.length > 0) {
      throw new Error(
        `Workload identity federation refuses to run while ${shadowing.join(', ')} is set: a static key would shadow federation.`,
      );
    }
  };
  refuseShadowing();

  let cached: { readonly value: string; readonly expiresAt: number } | undefined;
  let inflight: Promise<string> | undefined;

  const refresh = async (): Promise<string> => {
    refuseShadowing();
    const assertion = await options.identityToken.mint({ audience: config.audience });
    const response = await send(endpoint.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...config.requestHeaders },
      body: JSON.stringify({
        grant_type: jwtBearerGrant,
        assertion: assertion.token,
        federation_rule_id: config.federationRuleId,
        organization_id: config.organizationId,
        service_account_id: config.serviceAccountId,
        workspace_id: config.workspaceId,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Workload identity federation exchange was refused (HTTP ${response.status}).`);
    }
    const body: unknown = await response.json().catch(() => undefined);
    const accessToken = isRecord(body) ? body.access_token : undefined;
    if (typeof accessToken !== 'string' || accessToken === '') {
      throw new Error('Workload identity federation exchange returned no access token.');
    }
    const lifetime = isRecord(body) && typeof body.expires_in === 'number' && body.expires_in > 0
      ? body.expires_in
      : defaultLifetime;
    cached = { value: accessToken, expiresAt: now() + lifetime * 1000 };
    return accessToken;
  };

  return {
    kind: 'workloadIdentityFederation',
    ...(config.requestHeaders ? { requestHeaders: config.requestHeaders } : {}),
    async credential() {
      refuseShadowing();
      if (cached && cached.expiresAt - now() > skew) return cached.value;
      inflight ??= refresh().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The portable federation credential descriptor an AI backend carries (see `AIBackendCredential`). */
export interface ApplicationAIBackendFederationDescriptor extends WorkloadIdentityFederationCredentialConfig {
  readonly kind: 'workloadIdentityFederation';
  readonly identityToken: { readonly source: string; readonly region?: string };
}

/** Builds an identity token source from the descriptor's `identityToken` settings (region and so on). */
export type ApplicationIdentityTokenSourceFactory = (
  settings: { readonly region?: string },
) => ApplicationIdentityTokenSource;

/**
 * Turns a selected backend's federation descriptor into a credential source.
 * Identity token sources are injected by name, so the framework runtime holds
 * no cloud SDK and GCP or Kubernetes projected-token sources plug in beside AWS.
 */
export function createApplicationAIBackendCredentialSource(
  descriptor: ApplicationAIBackendFederationDescriptor,
  identityTokenSources: Readonly<Record<string, ApplicationIdentityTokenSourceFactory>>,
  options: Omit<WorkloadIdentityFederationCredentialOptions, 'identityToken'> = {},
): ApplicationAICredentialSource {
  if (descriptor.kind !== 'workloadIdentityFederation') {
    throw new Error('Unsupported AI backend credential source kind.');
  }
  const factory = Object.hasOwn(identityTokenSources, descriptor.identityToken.source)
    ? identityTokenSources[descriptor.identityToken.source]
    : undefined;
  if (!factory) {
    throw new Error(`No identity token source "${descriptor.identityToken.source}" is available to this runtime.`);
  }
  return createWorkloadIdentityFederationCredentialSource(descriptor, {
    ...options,
    identityToken: factory({ ...(descriptor.identityToken.region ? { region: descriptor.identityToken.region } : {}) }),
  });
}
