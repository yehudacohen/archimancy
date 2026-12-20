import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import type { ApplicationIdentityReference } from '@archimancy/core';
import type {
  ApplicationOAuthClient,
  ApplicationOAuthClientProvisioning,
  ApplicationOAuthAuthorizationProviderAdapter,
  ApplicationOAuthProtocolProviderAdapter,
  ApplicationOAuthProviderDecision,
  ApplicationOAuthTokenClientAuthentication,
  ApplicationOAuthTokenIntrospection,
  ApplicationOAuthTokenRequest,
  ApplicationOAuthTokenSet,
} from '@archimancy/identity';
import {
  normalizedOryBaseUrl,
  OryAdapterError,
  OryHttpTransport,
  type OryHttpTransportOptions,
  oryStringArray,
  requiredOryString,
} from './transport.js';
import { isTrustedOryAdapterError } from './provenance.js';

export interface OryHydraAdapterOptions extends OryHttpTransportOptions {
  readonly adminUrl: string;
  readonly publicUrl: string;
}

export interface OryHydraLoginRequest {
  readonly challenge: string;
  /** True when Hydra already authenticated this subject and expects no prompt. */
  readonly skip: boolean;
  readonly subject?: string;
  readonly clientId: string;
}

export interface OryHydraConsentRequest {
  readonly challenge: string;
  readonly subject: string;
  readonly clientId: string;
  readonly clientName?: string;
  readonly requestedScopes: readonly string[];
  readonly requestedAudience: readonly string[];
  /** RFC 8707 `resource` indicators on the authorization request. */
  readonly requestedResources: readonly string[];
}

export interface OryHydraConnectedClient {
  readonly clientId: string;
  readonly clientName?: string;
  readonly scopes: readonly string[];
}

const kratosIssuerClaim = 'archimancy_kratos_session_issuer';

interface OryHydraAccessTokenIntrospection extends ApplicationOAuthTokenIntrospection {
  readonly kratosSessionIssuer?: string;
}

/** A Hydra-managed claim, set only after the consent route checked the selected Kratos session. */
export function oryKratosIdentityFromHydraSession(
  token: ApplicationOAuthTokenIntrospection,
  selectedIssuer: string,
): ApplicationIdentityReference | undefined {
  if (!token.active || !token.subject || !token.clientId || token.subject === token.clientId
    || !('kratosSessionIssuer' in token) || typeof token.kratosSessionIssuer !== 'string'
    || !sameIdentityIssuer(token.kratosSessionIssuer, selectedIssuer)) return undefined;
  return { id: `identity:ory:${token.subject}`, kind: 'human', issuer: new URL(selectedIssuer).href.replace(/\/$/u, ''), subject: token.subject };
}

function sameIdentityIssuer(left: string, right: string): boolean {
  try { return new URL(left).href === new URL(right).href; }
  catch { return false; }
}

export class OryHydraOAuthAdapter
  implements ApplicationOAuthProtocolProviderAdapter
{
  readonly name = 'ory-hydra';
  readonly #adminUrl: URL;
  readonly #publicUrl: URL;
  readonly #publicOrigin: string;
  readonly #transport: OryHttpTransport;

  constructor(options: OryHydraAdapterOptions) {
    this.#adminUrl = normalizedOryBaseUrl(
      options.adminUrl,
      'Ory Hydra adminUrl',
    );
    this.#publicUrl = normalizedOryBaseUrl(
      options.publicUrl,
      'Ory Hydra publicUrl',
    );
    this.#publicOrigin = this.#publicUrl.origin;
    this.#transport = new OryHttpTransport(options);
  }

  /** The outbound client-credentials runtime needs only the public token endpoint. */
  static tokenClient(options: OryHttpTransportOptions & { readonly publicUrl: string }): Pick<ApplicationOAuthProtocolProviderAdapter, 'issueToken'> {
    const publicUrl = normalizedOryBaseUrl(options.publicUrl, 'Ory Hydra publicUrl');
    const transport = new OryHttpTransport(options);
    return { issueToken: request => issueHydraToken(transport, publicUrl, request) };
  }

  async decide(input: {
    readonly flow: Parameters<
      ApplicationOAuthAuthorizationProviderAdapter['decide']
    >[0]['flow'];
    readonly decision: 'approve' | 'deny';
    readonly idempotencyKey: string;
  }): Promise<ApplicationOAuthProviderDecision> {
    const challenge = requiredChallenge(
      input.flow.providerAuthorizationRequestId,
    );
    const request = await this.#consentRequest(challenge);
    assertConsentRequest(input.flow, request);
    const endpoint = input.decision === 'approve'
      ? 'admin/oauth2/auth/requests/consent/accept'
      : 'admin/oauth2/auth/requests/consent/reject';
    const url = new URL(endpoint, this.#adminUrl);
    url.searchParams.set('consent_challenge', challenge);
    const body = input.decision === 'approve'
      ? {
          grant_scope: [...input.flow.scopes],
          grant_access_token_audience: [...input.flow.audience],
          remember: false,
          context: {
            archimancy_flow_id: input.flow.id,
            archimancy_client_revision: input.flow.clientRevision,
          },
        }
      : {
          error: 'access_denied',
          error_description: 'The resource owner denied this request.',
          status_code: 403,
        };
    const { json } = await this.#transport.request(url, {
      method: 'PUT',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'idempotency-key': input.idempotencyKey,
      },
      body: JSON.stringify(body),
    });
    if (!json) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory Hydra consent decision response is empty.',
      );
    }
    const continuationUri = requiredOryString(
      json.redirect_to,
      'consent.redirect_to',
    );
    const continuation = new URL(continuationUri);
    if (continuation.origin !== this.#publicOrigin) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        `Ory Hydra returned continuation origin ${continuation.origin}, expected ${this.#publicOrigin}.`,
      );
    }
    return {
      id: `ory_hydra_consent_${createHash('sha256')
        .update(challenge)
        .update('\0')
        .update(input.decision)
        .digest('base64url')}`,
      providerAuthorizationRequestId: challenge,
      accepted: input.decision === 'approve',
      continuationUri: continuation.toString(),
      evidence: {
        provider: 'ory-hydra',
        consentRequestId:
          typeof request.consent_request_id === 'string'
            ? request.consent_request_id
            : challenge,
      },
    };
  }

  async provisionClient(
    input: ApplicationOAuthClientProvisioning,
  ): Promise<ApplicationOAuthClient> {
    const client = normalizedApplicationClient(input.client);
    if ((client.type === 'confidential' || client.type === 'service') && !input.secret?.trim()) {
      throw new Error(`OAuth client ${client.id} requires an explicit secret.`);
    }
    const { json } = await this.#transport.request(
      new URL('admin/clients', this.#adminUrl),
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(hydraClientBody(client, input.name, input.secret)),
      },
      [200, 201],
    );
    if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra client response is empty.');
    return normalizedHydraClient(json);
  }

  async client(clientId: string): Promise<ApplicationOAuthClient | undefined> {
    const id = requiredClientId(clientId);
    try {
      const { json } = await this.#transport.request(
        new URL(`admin/clients/${id}`, this.#adminUrl),
        { headers: { accept: 'application/json' } },
      );
      if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra client response is empty.');
      return normalizedHydraClient(json);
    } catch (error) {
      if (isTrustedOryAdapterError(error)
        && error instanceof OryAdapterError
        && error.status === 404) return undefined;
      throw error;
    }
  }

  async rotateClient(
    input: ApplicationOAuthClientProvisioning & { readonly secret: string },
  ): Promise<ApplicationOAuthClient> {
    const client = normalizedApplicationClient(input.client);
    const id = requiredClientId(client.id);
    const { json } = await this.#transport.request(
      new URL(`admin/clients/${id}`, this.#adminUrl),
      {
        method: 'PUT',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(hydraClientBody(client, input.name, input.secret)),
      },
    );
    if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra rotated client response is empty.');
    return normalizedHydraClient(json);
  }

  async revokeClient(clientId: string): Promise<void> {
    await this.#transport.request(
      new URL(`admin/clients/${requiredClientId(clientId)}`, this.#adminUrl),
      { method: 'DELETE', headers: { accept: 'application/json' } },
      [204],
    );
  }

  issueToken(request: ApplicationOAuthTokenRequest): Promise<ApplicationOAuthTokenSet> {
    return issueHydraToken(this.#transport, this.#publicUrl, request);
  }

  async introspectToken(token: string): Promise<OryHydraAccessTokenIntrospection> {
    const form = new URLSearchParams({ token: requiredSecret(token, 'token') });
    const { json } = await this.#transport.request(
      new URL('admin/oauth2/introspect', this.#adminUrl),
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
    );
    if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra introspection response is empty.');
    return normalizedHydraIntrospection(json);
  }

  async revokeToken(
    token: string,
    client: ApplicationOAuthTokenClientAuthentication,
    hint?: 'access_token' | 'refresh_token',
  ): Promise<void> {
    const form = new URLSearchParams({ token: requiredSecret(token, 'token') });
    if (hint) form.set('token_type_hint', hint);
    await this.#transport.request(
      new URL('oauth2/revoke', this.#publicUrl),
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
          ...clientAuthorization(client, form),
        },
        body: form.toString(),
      },
      [200, 204],
    );
  }

  /** The pending Hydra login request a login challenge names. */
  async loginRequest(challenge: string): Promise<OryHydraLoginRequest> {
    const json = await this.#challengeRequest('login', challenge);
    return {
      challenge: requiredChallenge(challenge),
      skip: json.skip === true,
      ...(typeof json.subject === 'string' && json.subject ? { subject: json.subject } : {}),
      clientId: requiredOryString(objectValue(json.client).client_id, 'login.client.client_id'),
    };
  }

  /** Accepts a login for the identity the caller authenticated; returns Hydra's continuation. */
  async acceptLogin(challenge: string, subject: string): Promise<string> {
    return this.#continuation('login/accept', challenge, {
      subject: requiredOryString(subject, 'login subject'),
      remember: false,
    });
  }

  /** The pending Hydra consent request a consent challenge names. */
  async consentRequest(challenge: string): Promise<OryHydraConsentRequest> {
    const json = await this.#consentRequest(requiredChallenge(challenge));
    const client = objectValue(json.client);
    const clientName = typeof client.client_name === 'string' && client.client_name.trim()
      ? client.client_name.trim()
      : undefined;
    return {
      challenge,
      subject: requiredOryString(json.subject, 'consent.subject'),
      clientId: requiredOryString(client.client_id, 'consent.client.client_id'),
      ...(clientName ? { clientName } : {}),
      requestedScopes: scopeList(json.requested_scope),
      requestedAudience: scopeList(json.requested_access_token_audience),
      requestedResources: requestedResources(json.request_url),
    };
  }

  /**
   * Grants the chosen subset of the requested scopes and audiences. A
   * requested RFC 8707 resource may be granted as an audience: Hydra's
   * open-source build does not turn `resource` into the token audience itself.
   */
  async acceptConsent(
    request: OryHydraConsentRequest,
    grant: {
      readonly scopes: readonly string[];
      readonly audience: readonly string[];
      /** The issuer of the verified browser session for this consent's subject. */
      readonly kratosSessionIssuer?: string;
    },
  ): Promise<string> {
    for (const scope of grant.scopes) {
      if (!request.requestedScopes.includes(scope)) {
        throw new OryAdapterError('ORY_REQUEST_REJECTED', `Scope ${scope} was not requested.`);
      }
    }
    for (const audience of grant.audience) {
      if (!request.requestedAudience.includes(audience) && !request.requestedResources.includes(audience)) {
        throw new OryAdapterError('ORY_REQUEST_REJECTED', `Audience ${audience} was not requested.`);
      }
    }
    return this.#continuation('consent/accept', request.challenge, {
      grant_scope: [...grant.scopes],
      grant_access_token_audience: [...grant.audience],
      remember: false,
      ...(grant.kratosSessionIssuer ? {
        session: { access_token: { [kratosIssuerClaim]: new URL(grant.kratosSessionIssuer).href } },
      } : {}),
    });
  }

  async rejectConsent(challenge: string): Promise<string> {
    return this.#continuation('consent/reject', challenge, {
      error: 'access_denied',
      error_description: 'The resource owner denied this request.',
      status_code: 403,
    });
  }

  /** Clients the subject has granted access to, with the scopes each holds. */
  async connectedClients(subject: string): Promise<readonly OryHydraConnectedClient[]> {
    const url = new URL('admin/oauth2/auth/sessions/consent', this.#adminUrl);
    url.searchParams.set('subject', requiredOryString(subject, 'subject'));
    const { list: sessions = [], json } = await this.#transport.request(url, { headers: { accept: 'application/json' } });
    if (json) {
      throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra consent sessions must be a list.');
    }
    const byClient = new Map<string, { clientName?: string; scopes: Set<string> }>();
    for (const value of sessions) {
      const session = objectValue(value);
      const client = objectValue(objectValue(session.consent_request).client);
      const clientId = requiredOryString(client.client_id, 'consent session client_id');
      const entry = byClient.get(clientId) ?? { scopes: new Set<string>() };
      if (typeof client.client_name === 'string' && client.client_name.trim()) entry.clientName = client.client_name.trim();
      for (const scope of scopeList(session.grant_scope)) entry.scopes.add(scope);
      byClient.set(clientId, entry);
    }
    return [...byClient.entries()]
      .map(([clientId, entry]) => ({
        clientId,
        ...(entry.clientName ? { clientName: entry.clientName } : {}),
        scopes: [...entry.scopes].sort(),
      }))
      .sort((left, right) => left.clientId.localeCompare(right.clientId));
  }

  /** Revokes one client's consent for the subject, and with it every token Hydra issued under it. */
  async revokeConnectedClient(subject: string, clientId: string): Promise<void> {
    const url = new URL('admin/oauth2/auth/sessions/consent', this.#adminUrl);
    url.searchParams.set('subject', requiredOryString(subject, 'subject'));
    url.searchParams.set('client', requiredClientId(clientId));
    await this.#transport.request(url, { method: 'DELETE', headers: { accept: 'application/json' } }, [204]);
  }

  async #challengeRequest(
    kind: 'login',
    challenge: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    const url = new URL(`admin/oauth2/auth/requests/${kind}`, this.#adminUrl);
    url.searchParams.set(`${kind}_challenge`, requiredChallenge(challenge));
    const { json } = await this.#transport.request(url, { headers: { accept: 'application/json' } });
    if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', `Ory Hydra ${kind} request is empty.`);
    return json;
  }

  async #continuation(
    endpoint: 'login/accept' | 'consent/accept' | 'consent/reject',
    challenge: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const kind = endpoint.startsWith('login') ? 'login' : 'consent';
    const url = new URL(`admin/oauth2/auth/requests/${endpoint}`, this.#adminUrl);
    url.searchParams.set(`${kind}_challenge`, requiredChallenge(challenge));
    const { json } = await this.#transport.request(url, {
      method: 'PUT',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const continuation = new URL(requiredOryString(json?.redirect_to, `${kind}.redirect_to`));
    if (continuation.origin !== this.#publicOrigin) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        `Ory Hydra returned continuation origin ${continuation.origin}, expected ${this.#publicOrigin}.`,
      );
    }
    return continuation.toString();
  }

  async ready(): Promise<void> {
    await this.#transport.request(
      new URL('health/ready', this.#adminUrl),
      { headers: { accept: 'application/json' } },
      [200],
    );
  }

  async #consentRequest(
    challenge: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    const url = new URL(
      'admin/oauth2/auth/requests/consent',
      this.#adminUrl,
    );
    url.searchParams.set('consent_challenge', challenge);
    const { json } = await this.#transport.request(url, {
      headers: { accept: 'application/json' },
    });
    if (!json) {
      throw new OryAdapterError(
        'ORY_RESPONSE_INVALID',
        'Ory Hydra consent request is empty.',
      );
    }
    return json;
  }
}

async function issueHydraToken(
  transport: OryHttpTransport, publicUrl: URL, request: ApplicationOAuthTokenRequest,
): Promise<ApplicationOAuthTokenSet> {
  const form = new URLSearchParams({ grant_type: request.grantType });
  switch (request.grantType) {
    case 'authorization_code':
      form.set('code', requiredSecret(request.code, 'authorization code'));
      form.set('redirect_uri', normalizedRedirectUri(request.redirectUri));
      form.set('code_verifier', requiredSecret(request.codeVerifier, 'PKCE code verifier'));
      break;
    case 'refresh_token':
      form.set('refresh_token', requiredSecret(request.refreshToken, 'refresh token'));
      if (request.scopes) form.set('scope', normalizedStringList(request.scopes, 'refresh scopes').join(' '));
      break;
    case 'client_credentials':
      form.set('scope', normalizedStringList(request.scopes, 'client credential scopes').join(' '));
      break;
  }
  for (const resource of request.resources ?? []) form.append('resource', normalizedAbsoluteUri(resource, 'resource'));
  for (const audience of request.audience ?? []) form.append('audience', requiredSecret(audience, 'audience'));
  const { json } = await transport.request(
    new URL('oauth2/token', publicUrl),
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        ...clientAuthorization(request.client, form),
      },
      body: form.toString(),
    },
  );
  if (!json) throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory Hydra token response is empty.');
  return normalizedHydraTokenSet(json);
}

function assertConsentRequest(
  flow: Parameters<
    ApplicationOAuthAuthorizationProviderAdapter['decide']
  >[0]['flow'],
  request: Readonly<Record<string, unknown>>,
): void {
  const challenge = requiredOryString(request.challenge, 'consent.challenge');
  const subject = requiredOryString(request.subject, 'consent.subject');
  const clientValue = request.client;
  if (!clientValue || typeof clientValue !== 'object' || Array.isArray(clientValue)) {
    throw new OryAdapterError(
      'ORY_RESPONSE_INVALID',
      'Ory Hydra consent request has no client.',
    );
  }
  const clientId = requiredOryString(
    Reflect.get(clientValue, 'client_id'),
    'consent.client.client_id',
  );
  const scopes = oryStringArray(request.requested_scope, 'consent.requested_scope');
  const audience = oryStringArray(
    request.requested_access_token_audience,
    'consent.requested_access_token_audience',
  );
  if (
    challenge !== flow.providerAuthorizationRequestId
    || subject !== flow.resourceOwner.subject
    || clientId !== flow.clientId
    || !sameSet(scopes, flow.scopes)
    || !sameSet(audience, flow.audience)
  ) {
    throw new OryAdapterError(
      'ORY_REQUEST_REJECTED',
      `Ory Hydra consent request does not match bound flow ${flow.id}.`,
    );
  }
}

function requiredChallenge(value: string): string {
  if (!value.trim() || value.length > 4096) {
    throw new Error('Ory Hydra consent challenge is invalid.');
  }
  return value;
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length
    && left.every((value) => right.includes(value));
}

function normalizedApplicationClient(client: ApplicationOAuthClient): ApplicationOAuthClient {
  const id = requiredClientId(client.id);
  const redirectUris = client.redirectUris.map(normalizedRedirectUri);
  const grantTypes = [...new Set(client.grantTypes)];
  if (client.type === 'public' && !client.requirePkce) throw new Error(`Public OAuth client ${id} must require PKCE.`);
  if (client.type === 'public' && grantTypes.includes('client_credentials')) {
    throw new Error(`Public OAuth client ${id} cannot use client_credentials.`);
  }
  return {
    ...client,
    id,
    redirectUris,
    allowedScopes: normalizedStringList(client.allowedScopes, 'allowed scopes'),
    allowedResources: client.allowedResources.map((value) => normalizedAbsoluteUri(value, 'allowed resource')),
    allowedAudience: normalizedStringList(client.allowedAudience, 'allowed audience'),
    grantTypes,
  };
}

function hydraClientBody(client: ApplicationOAuthClient, name: string, secret?: string) {
  return {
    client_id: client.id,
    client_name: requiredSecret(name, 'client name'),
    ...(secret ? { client_secret: requiredSecret(secret, 'client secret') } : {}),
    token_endpoint_auth_method: client.type === 'public' ? 'none' : 'client_secret_basic',
    redirect_uris: [...client.redirectUris],
    grant_types: [...client.grantTypes],
    response_types: client.grantTypes.includes('authorization_code') ? ['code'] : [],
    scope: client.allowedScopes.join(' '),
    audience: [...client.allowedAudience],
    metadata: {
      archimancy_revision: client.revision,
      archimancy_type: client.type,
      archimancy_state: client.state,
      archimancy_require_pkce: client.requirePkce,
      archimancy_resources: [...client.allowedResources],
    },
  };
}

function normalizedHydraClient(value: Readonly<Record<string, unknown>>): ApplicationOAuthClient {
  const metadataValue = value.metadata;
  const metadata = metadataValue && typeof metadataValue === 'object' && !Array.isArray(metadataValue)
    // typecast: the provider payload boundary rejects null/arrays before reading the metadata record.
    ? metadataValue as Readonly<Record<string, unknown>>
    : {};
  const type = metadata.archimancy_type;
  const normalizedType = type === 'public' || type === 'confidential' || type === 'service'
    ? type
    : value.token_endpoint_auth_method === 'none'
      ? 'public'
      : 'confidential';
  const grantTypes = oryStringArray(value.grant_types ?? [], 'client.grant_types')
    .filter((item): item is ApplicationOAuthClient['grantTypes'][number] =>
      item === 'authorization_code' || item === 'refresh_token' || item === 'client_credentials'
      || item === 'urn:ietf:params:oauth:grant-type:device_code');
  const state = metadata.archimancy_state === 'revoked' ? 'revoked' : 'active';
  return {
    apiVersion: 'archimancy.oauth/v1alpha1',
    id: requiredOryString(value.client_id, 'client.client_id'),
    type: normalizedType,
    redirectUris: oryStringArray(value.redirect_uris ?? [], 'client.redirect_uris').map(normalizedRedirectUri),
    allowedScopes: stringScope(value.scope),
    allowedResources: Array.isArray(metadata.archimancy_resources)
      ? oryStringArray(metadata.archimancy_resources, 'client.metadata.archimancy_resources')
      : [],
    allowedAudience: oryStringArray(value.audience ?? [], 'client.audience'),
    grantTypes,
    requirePkce: metadata.archimancy_require_pkce === true || normalizedType === 'public',
    state,
    revision: typeof metadata.archimancy_revision === 'string' && metadata.archimancy_revision.trim()
      ? metadata.archimancy_revision
      : digestJson(value),
  };
}

function normalizedHydraTokenSet(value: Readonly<Record<string, unknown>>): ApplicationOAuthTokenSet {
  const expiresIn = Number(value.expires_in);
  if (!Number.isSafeInteger(expiresIn) || expiresIn < 1) {
    throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory token response has invalid expires_in.');
  }
  return {
    accessToken: requiredOryString(value.access_token, 'token.access_token'),
    tokenType: requiredOryString(value.token_type, 'token.token_type'),
    expiresIn,
    scope: stringScope(value.scope),
    ...(typeof value.refresh_token === 'string' && value.refresh_token ? { refreshToken: value.refresh_token } : {}),
    ...(typeof value.id_token === 'string' && value.id_token ? { idToken: value.id_token } : {}),
  };
}

function normalizedHydraIntrospection(
  value: Readonly<Record<string, unknown>>,
): OryHydraAccessTokenIntrospection {
  const active = value.active === true;
  const kratosIssuer = objectValue(value.ext)[kratosIssuerClaim];
  return {
    active,
    scope: stringScope(value.scope),
    audience: typeof value.aud === 'string'
      ? [value.aud]
      : Array.isArray(value.aud)
        ? oryStringArray(value.aud, 'introspection.aud')
        : [],
    ...(typeof value.client_id === 'string' ? { clientId: value.client_id } : {}),
    ...(typeof value.sub === 'string' ? { subject: value.sub } : {}),
    ...(typeof value.iss === 'string' ? { issuer: value.iss } : {}),
    ...(typeof value.token_type === 'string' ? { tokenType: value.token_type } : {}),
    ...(typeof value.iat === 'number' ? { issuedAt: value.iat } : {}),
    ...(typeof value.exp === 'number' ? { expiresAt: value.exp } : {}),
    ...(typeof kratosIssuer === 'string' && kratosIssuer.length <= 1024 ? { kratosSessionIssuer: kratosIssuer } : {}),
  };
}

function clientAuthorization(
  client: ApplicationOAuthTokenClientAuthentication,
  form: URLSearchParams,
): Readonly<Record<string, string>> {
  const id = requiredClientId(client.clientId);
  if (!client.clientSecret) {
    form.set('client_id', id);
    return {};
  }
  const encoded = Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(requiredSecret(client.clientSecret, 'client secret'))}`).toString('base64');
  return { authorization: `Basic ${encoded}` };
}

function requiredClientId(value: string): string {
  if (!value.trim() || value.length > 255 || !/^[A-Za-z0-9._~-]+$/u.test(value)) {
    throw new Error('OAuth client ID is invalid.');
  }
  return encodeURIComponent(value);
}

function requiredSecret(value: string, field: string): string {
  if (!value.trim() || value.length > 16 * 1024) throw new Error(`OAuth ${field} is invalid.`);
  return value;
}

function normalizedRedirectUri(value: string): string {
  return normalizedAbsoluteUri(value, 'redirect URI');
}

function normalizedAbsoluteUri(value: string, field: string): string {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error(`OAuth ${field} is invalid.`);
  }
  if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error(`OAuth ${field} must use HTTPS outside loopback.`);
  }
  return url.toString();
}

function normalizedStringList(value: readonly string[], field: string): string[] {
  const normalized = [...new Set(value.map((item) => requiredSecret(item, field)))];
  if (normalized.some((item) => /\s/u.test(item))) throw new Error(`OAuth ${field} must not contain whitespace.`);
  return normalized;
}

function stringScope(value: unknown): string[] {
  if (value === undefined || value === null || value === '') return [];
  if (typeof value !== 'string') throw new OryAdapterError('ORY_RESPONSE_INVALID', 'Ory scope must be a string.');
  return [...new Set(value.split(/\s+/u).filter(Boolean))];
}

function digestJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** Hydra sends scope and audience lists as JSON arrays on login and consent records. */
/** The `resource` parameters of the original authorization request; malformed ones are ignored. */
function requestedResources(requestUrl: unknown): string[] {
  if (typeof requestUrl !== 'string' || !requestUrl) return [];
  let url: URL;
  try { url = new URL(requestUrl); } catch { return []; }
  const resources = new Set<string>();
  for (const value of url.searchParams.getAll('resource')) {
    try { resources.add(normalizedAbsoluteUri(value, 'resource')); } catch { /* not a usable resource indicator */ }
  }
  return [...resources];
}

function scopeList(value: unknown): string[] {
  if (Array.isArray(value)) return [...new Set(oryStringArray(value, 'scope list'))];
  return stringScope(value);
}
