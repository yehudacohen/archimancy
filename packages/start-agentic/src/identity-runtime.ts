// typecast-file-boundary: Installation input is validated before it selects a provider runtime endpoint.
import { createHash } from 'node:crypto';
import type { ApplicationIdentityHttpContext } from '@archimancy/archimancy';
import { readApplicationEksProductMachineGrants } from '@archimancy/deployment-contract';
import {
  applicationApprovalsPath,
  type ApplicationPrincipal,
  type ApplicationRequestAdmission,
  type ApplicationRequestIdentityEvidence,
  canonicalJsonV1String,
  type JsonObject,
  type JsonValue,
} from '@archimancy/core';
import {
  createDeterministicApplicationAdmission,
} from '@archimancy/identity';
import {
  type ApplicationIdentityAccountView,
  type ApplicationIdentityContinuation,
  type ApplicationIdentityExternalProviderView,
  type ApplicationIdentityFlowField,
  type ApplicationIdentityFlowMessage,
  type ApplicationIdentityFlowView,
  type ApplicationIdentityPublicError,
  type ApplicationIdentitySessionDeviceView,
  type ApplicationIdentityTransitionInput,
  type ApplicationIdentitySessionView,
  applicationIdentityHttpProtocol,
} from '@archimancy/identity/client';
import { ApplicationOAuthResourceAdmissionError, createApplicationOAuthResourceIdentityEvidence } from '@archimancy/identity/server';
import { createOryApprovalRoutes, OryHydraOAuthAdapter, OryKratosIdentityAdapter } from '@archimancy/identity-ory';
import {
  type AgenticWorkspaceAccess,
  type AgenticWorkspaceAccessLookup,
  lookupAgenticWorkspaceAccess,
} from './workspace-access.js';
import {
  type AgenticVerifiedIdentityProjection,
  type AgenticVerifiedIdentityProjectionContext,
  projectVerifiedAgenticIdentityEvidence,
} from './identity-evidence-projection.js';

export type { AgenticVerifiedIdentityProjection, AgenticVerifiedIdentityProjectionContext }
  from './identity-evidence-projection.js';

export type AgenticOryIdentityProfile = 'starter' | 'dedicated' | 'external';

export const agenticWorkspaceCookieName = 'archimancy_workspace';

export type { AgenticWorkspaceAccess, AgenticWorkspaceAccessLookup } from './workspace-access.js';

export interface AuthenticateAgenticStarterRequestOptions {
  /**
   * Explicit product-owned workspace bootstrap.
   *
   * The maintained Starter identity does not invent a tenancy model. Products
   * that include the workspace domain may opt into its bootstrap deliberately.
   */
  readonly bootstrap?: (
    input: {
      readonly application: string;
      readonly principalId: string;
    },
  ) => Promise<AgenticWorkspaceAccess>;
  /** Deterministic test seam; production validates selected workspaces in PostgreSQL. */
  readonly lookup?: AgenticWorkspaceAccessLookup;
}

/** Optional query admission never bootstraps the credential-free developer identity. */
export async function authenticateOptionalAgenticStarterRequest(
  request: Request,
  options: AuthenticateAgenticStarterRequestOptions = {},
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // Starter has no bearer credential adapter. An explicit credential cannot downgrade to a visitor.
  if (request.headers.has('authorization')) return { state: 'rejected' };
  if (starterIdentitySignedOut(request) || !requestCookie(request, agenticWorkspaceCookieName)) return { state: 'absent' };
  return { state: 'authenticated', admission: await authenticateAgenticStarterRequest(request, options) };
}

/**
 * Credential-free Starter admission. The deterministic principal is real
 * framework identity evidence; a selected workspace is admitted separately
 * from server-side database state and never trusted from the browser cookie.
 * A cookie-less request does not create product-domain tenancy records.
 */
export async function authenticateAgenticStarterRequest(
  request: Request,
  options: AuthenticateAgenticStarterRequestOptions = {},
): Promise<ApplicationRequestAdmission> {
  // This credential-free provider cannot validate an explicit Authorization credential.
  // Reject it before identity, workspace or receipt-progress admission, as optional admission does.
  if (request.headers.has('authorization') || starterIdentitySignedOut(request)) {
    throw new AgenticStarterAuthenticationRequiredError();
  }
  const admission = agenticStarterAdmission();
  if (isReceiptBackedCommandProgress(request)) {
    return authenticatedAgenticStarterAdmission(admission);
  }
  let selected: string | undefined;
  try {
    selected = selectedWorkspaceId(request);
  } catch (error) {
    if (!isApplicationIdentitySessionRequest(request)
      || !(error instanceof AgenticWorkspaceSelectorError)) {
      throw error;
    }
    return authenticatedAgenticStarterAdmission(admission);
  }
  if (selected) {
    try {
      return await admitAgenticWorkspaceRequest(
        request,
        admission,
        options.lookup ?? lookupAgenticWorkspaceAccess,
      );
    } catch (error) {
      if (!isApplicationIdentitySessionRequest(request)) {
        throw error;
      }
      // A session read proves authentication, not workspace authority. If the
      // selected workspace is stale or its authority store is temporarily
      // unavailable, preserve the authenticated principal while deliberately
      // withholding every workspace-scoped role and trusted-context field.
      return authenticatedAgenticStarterAdmission(admission);
    }
  }
  if (options.bootstrap) {
    const access = await options.bootstrap({
      application: requiredEnv(
        'ARCHIMANCY_APPLICATION_NAME',
        'Agentic Starter identity requires ARCHIMANCY_APPLICATION_NAME.',
      ),
      principalId: admission.principal.id,
    });
    return admissionWithAgenticWorkspaceAccess(admission, access);
  }
  return authenticatedAgenticStarterAdmission(admission);
}

function authenticatedAgenticStarterAdmission(
  admission: ApplicationRequestAdmission,
): ApplicationRequestAdmission {
  const current = authenticatedAgenticWorkspaceIdentity(admission);
  return freezeAdmission(current.principal, current.trustedContext);
}

type AgenticWorkspaceIdentity = {
  readonly principal: { readonly id: string; readonly roles?: readonly string[] };
  readonly trustedContext: ApplicationRequestAdmission['trustedContext'];
};

function authenticatedAgenticWorkspaceIdentity<T extends AgenticWorkspaceIdentity>(identity: T): T {
  const current = withoutAgenticWorkspaceAuthority(identity);
  return Object.freeze({ ...current, principal: withRoles(current.principal, ['authenticated']) });
}

/** Workspace authority is established afresh from the current selector and
 * owning lookup, never inherited from a previously admitted workspace. */
function withoutAgenticWorkspaceAuthority<T extends AgenticWorkspaceIdentity>(admission: T): T {
  const { workspaceId: _workspaceId, workspaceRole: _workspaceRole, principalScope: _principalScope,
    ...context } = admission.trustedContext;
  return Object.freeze({ ...admission,
    principal: Object.freeze({ ...admission.principal,
      roles: Object.freeze((admission.principal.roles ?? []).filter(role =>
        role !== 'workspace-owner' && role !== 'workspace-administrator' && role !== 'workspace-member')),
    }), trustedContext: Object.freeze({ ...context, principalScope: admission.principal.id }),
  });
}

function agenticStarterAdmission(): ApplicationRequestAdmission {
  const application = requiredEnv(
    'ARCHIMANCY_APPLICATION_NAME',
    'Agentic Starter identity requires ARCHIMANCY_APPLICATION_NAME.',
  );
  const issuer = `archimancy://${application}/identity/deterministic`;
  return createDeterministicApplicationAdmission({
      mode: 'starter',
      application,
      subject: 'local-developer',
      audience: [application],
      // Product authentication is provider evidence. Application-operator
      // authority is bootstrapped separately into the canonical grant store.
      roles: ['authenticated'],
      trustedContext: { issuer },
      catalogRevision: agenticCatalogRevision(application),
      authorityRevision: agenticAuthorityRevision(application),
    });
}

/** The operation catalog and authority revisions an Agentic Starter principal carries. */
function agenticCatalogRevision(application: string): string {
  return `${application}-catalog-v1`;
}

function agenticAuthorityRevision(application: string): string {
  return `${application}-authority-v1`;
}

/** Application-owned attribute association after genuine Ory verification and
 * the maintained workspace lookup. This cannot supply identity or roles. */
export interface AgenticProfileIdentityProjection<TDependencies> {
  readonly dependencies: TDependencies;
  readonly project: (
    evidence: ApplicationRequestIdentityEvidence,
    context: AgenticVerifiedIdentityProjectionContext<TDependencies>,
  ) => Promise<AgenticVerifiedIdentityProjection>;
}

/** Server-only runtime adapter used by generated identity callbacks. The
 * optional association runs OUTSIDE session/workspace fallback handling: its
 * failure or cancellation never restores old attributes or admits a visitor. */
export async function authenticateAgenticProfileRequest<TDependencies = undefined>(
  request: Request,
  profile: AgenticOryIdentityProfile,
  projection?: AgenticProfileIdentityProjection<TDependencies>,
): Promise<ApplicationRequestAdmission | undefined> {
  const selected = agenticRuntimeOryIdentity(profile);
  const association = projection ? { project: projection.project, dependencies: projection.dependencies } : undefined;
  const now = new Date();
  const catalogRevision = agenticCatalogRevision(selected.application);
  const authorityRevision = agenticAuthorityRevision(selected.application);
  const verified = await authenticateAgenticProfileEvidence(request, selected, now);
  if (!verified) return undefined;
  let projected = verified;
  if (association) {
    if (typeof association.project !== 'function') throw new Error('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    request.signal.throwIfAborted();
    projected = await projectVerifiedAgenticIdentityEvidence(verified, association.project, {
      application: selected.application, profile, now: new Date().toISOString(),
      dependencies: association.dependencies, signal: request.signal,
    });
    // The kernel and its caller are two distinct await continuations. An
    // abort between them must still withhold canonical admission.
    request.signal.throwIfAborted();
  }
  if (association && projected.principal.expiresAt !== undefined
    && Date.parse(projected.principal.expiresAt) <= Date.now()) throw new Error('AGENTIC_IDENTITY_PROJECTION_REFUSED');
  // Only the owning runtime supplies canonical fields, after verification,
  // workspace authority and optional association. No admitted DTO is stripped
  // and recycled as purported provider verification.
  return freezeAdmission({ ...projected.principal, catalogRevision, authorityRevision,
    admittedAt: now.toISOString(), trustedContextDigest: digestTrustedContext(projected.trustedContext) }, projected.trustedContext);
}

async function authenticateAgenticProfileEvidence(
  request: Request,
  options: ReturnType<typeof agenticRuntimeOryIdentity>,
  now: Date,
): Promise<ApplicationRequestIdentityEvidence | undefined> {
  const trustedContext = Object.freeze({ issuer: options.issuer });
  const adapter = new OryKratosIdentityAdapter({
    publicUrl: options.publicUrl,
    adminUrl: options.adminUrl,
    issuer: options.issuer,
    ...(options.selfServiceUiPaths ? { selfServiceUiPaths: options.selfServiceUiPaths } : {}),
  });
  const verified = await adapter.authenticateEvidence(request, {
    application: options.application, audience: [options.application], trustedContext, now,
  });
  if (!verified) return undefined;
  if (isReceiptBackedCommandProgress(request)) {
    return authenticatedAgenticWorkspaceIdentity(verified);
  }
  try {
    return await admitAgenticWorkspaceIdentity(request, verified, lookupAgenticWorkspaceAccess);
  } catch (error) {
    if (!isApplicationIdentitySessionRequest(request)) throw error;
    return authenticatedAgenticWorkspaceIdentity(verified);
  }
}

/** Optional Ory admission distinguishes a missing session from a bad presented credential. */
export async function authenticateOptionalAgenticProfileRequest<TDependencies = undefined>(
  request: Request,
  profile: AgenticOryIdentityProfile,
  projection?: AgenticProfileIdentityProjection<TDependencies>,
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // The maintained Ory adapter accepts browser sessions, not bearer credentials.
  if (request.headers.has('authorization')) return { state: 'rejected' };
  if (!requestCookie(request, 'ory_kratos_session')) return { state: 'absent' };
  const admission = await authenticateAgenticProfileRequest(request, profile, projection);
  return admission ? { state: 'authenticated', admission } : { state: 'rejected' };
}

function presentsMachineCredential(request: Request): boolean {
  return request.headers.has('authorization') || new URL(request.url).searchParams.has('access_token');
}

function agenticPlatformHydra() {
  const publicUrl = requiredEnv('ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', 'Platform machine identity requires a Hydra issuer.');
  const adminUrl = requiredEnv('ARCHIMANCY_ORY_HYDRA_ADMIN_URL', 'Platform machine identity requires a Hydra admin endpoint.');
  return { issuer: publicUrl, provider: new OryHydraOAuthAdapter({ publicUrl, adminUrl }) };
}

/** The platform admits a bearer credential through its own Hydra and the producer's declared grants. */
export async function authenticateAgenticPlatformOryRequest(request: Request) {
  if (!presentsMachineCredential(request)) return authenticateAgenticProfileRequest(request, 'starter');
  const { issuer, provider } = agenticPlatformHydra();
  const grants = requiredEnv('ARCHIMANCY_ORY_MACHINE_GRANTS', 'Platform machine identity requires its declared grants.');
  const authenticate = createApplicationOAuthResourceIdentityEvidence({ issuer, provider, workloadGrants: readApplicationEksProductMachineGrants(grants) });
  try {
    const evidence = await authenticate(request, { resource: issuer, audience: issuer });
    if (!evidence.principal.roles?.length) return undefined;
    return Object.freeze({ ...evidence, trustedContext: Object.freeze({
      ...evidence.trustedContext, issuer, principalScope: evidence.principal.id,
    }) });
  } catch (error) {
    if (error instanceof ApplicationOAuthResourceAdmissionError) return undefined;
    throw error;
  }
}

export async function authenticateOptionalAgenticPlatformOryRequest(request: Request): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  if (!presentsMachineCredential(request)) return authenticateOptionalAgenticProfileRequest(request, 'starter');
  const admission = await authenticateAgenticPlatformOryRequest(request);
  return admission ? { state: 'authenticated', admission } : { state: 'rejected' };
}

export async function readyAgenticPlatformOryIdentity(): Promise<void> {
  await Promise.all([readyAgenticProfileIdentity('starter'), agenticPlatformHydra().provider.ready()]);
}

/**
 * A signed command-progress cursor observes an operation that was authorized
 * against its persisted issuance receipt. Requiring a mutable workspace
 * selector to remain valid would make successful workspace deletion
 * unobservable, so this exact boundary authenticates identity without
 * promoting the browser cookie into fresh trusted context.
 */
function isReceiptBackedCommandProgress(request: Request): boolean {
  if (request.method !== 'POST') return false;
  const pathname = new URL(request.url).pathname;
  return /\/commands\/[^/]+\/progress$/u.test(pathname);
}

/**
 * Promotes one untrusted browser selector into trusted execution context only
 * after proving the authenticated principal owns or belongs to the workspace.
 *
 * Exported for deterministic adapter and security-contract tests. Applications
 * normally receive this behavior from the maintained profile.
 */
export async function admitAgenticWorkspaceRequest(
  request: Request,
  admission: ApplicationRequestAdmission,
  lookup: AgenticWorkspaceAccessLookup,
): Promise<ApplicationRequestAdmission> {
  const current = await admitAgenticWorkspaceIdentity(request, admission, lookup);
  return freezeAdmission(current.principal, current.trustedContext);
}

async function admitAgenticWorkspaceIdentity<T extends AgenticWorkspaceIdentity>(
  request: Request, admission: T, lookup: AgenticWorkspaceAccessLookup,
): Promise<T> {
  const workspaceId = selectedWorkspaceId(request);
  const current = withoutAgenticWorkspaceAuthority(admission);
  const authenticated = withRoles(current.principal, ['authenticated']);
  if (!workspaceId) {
    return Object.freeze({ ...current, principal: authenticated });
  }
  const access = await lookup({
    workspaceId,
    principalId: authenticated.id,
  });
  if (!access || access.workspaceId !== workspaceId) {
    throw new AgenticWorkspaceAdmissionError(workspaceId);
  }
  return identityWithAgenticWorkspaceAccess(current, access);
}

function admissionWithAgenticWorkspaceAccess(
  admission: ApplicationRequestAdmission, access: AgenticWorkspaceAccess,
): ApplicationRequestAdmission {
  const current = identityWithAgenticWorkspaceAccess(admission, access);
  return freezeAdmission(current.principal, current.trustedContext);
}

function identityWithAgenticWorkspaceAccess<T extends AgenticWorkspaceIdentity>(
  admission: T, access: AgenticWorkspaceAccess,
): T {
  const current = withoutAgenticWorkspaceAuthority(admission);
  const authenticated = withRoles(current.principal, ['authenticated']);
  const trustedContext = Object.freeze({
    ...current.trustedContext,
    principalScope: access.workspaceId,
    workspaceId: access.workspaceId,
    workspaceRole: access.role,
  }) satisfies JsonObject;
  return Object.freeze({ ...current, principal: withRoles(authenticated, [access.role]), trustedContext });
}

export class AgenticWorkspaceAdmissionError extends Error {
  readonly code = 'ARCHIMANCY_WORKSPACE_ACCESS_DENIED';
  readonly workspaceId: string;

  constructor(workspaceId: string) {
    super(
      `Authenticated identity is not permitted to use workspace ${workspaceId}.`,
    );
    this.name = 'AgenticWorkspaceAdmissionError';
    this.workspaceId = workspaceId;
  }
}

class AgenticWorkspaceSelectorError extends Error {
  readonly code = 'ARCHIMANCY_WORKSPACE_SELECTOR_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'AgenticWorkspaceSelectorError';
  }
}

class AgenticStarterAuthenticationRequiredError extends Error {
  readonly code = 'ARCHIMANCY_AUTHENTICATION_REQUIRED';
  readonly status = 401;

  constructor() {
    super('Sign in before accessing the application.');
    this.name = 'AgenticStarterAuthenticationRequiredError';
  }
}

/** Credential-free readiness probe for the selected Ory identity boundary. */
export async function readyAgenticProfileIdentity(
  profile: AgenticOryIdentityProfile,
): Promise<void> {
  const options = agenticRuntimeOryIdentity(profile);
  await new OryKratosIdentityAdapter({
    publicUrl: options.publicUrl,
    adminUrl: options.adminUrl,
    issuer: options.issuer,
  }).ready();
}

/**
 * Complete credential-free identity protocol for Starter and Developer.
 *
 * Starter has one deterministic local operator, so registration/login flows
 * resolve to the same admitted identity without inventing production
 * credentials. The UI remains identical when a live provider is selected.
 */
export async function handleAgenticStarterIdentityRequest(
  request: Request,
  context?: ApplicationIdentityHttpContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = agenticIdentityPath(url, context);
  const crossOrigin = rejectCrossOriginIdentityRequest(request, url.origin);
  if (crossOrigin) return crossOrigin;
  try {
    if (path[0] === 'session' && request.method === 'DELETE') {
      return identityJson(
        anonymousIdentitySession(),
        200,
        [starterIdentitySessionCookie(request, true)],
      );
    }
    if (starterIdentitySignedOut(request) && path[0] !== 'flows') {
      return identityError(
        'authentication_required',
        'Sign in before accessing account identity operations.',
        401,
      );
    }
    // Identity admission is deliberately independent from the product's
    // workspace selector. A stale, deleted, or malformed workspace cookie must
    // never prevent a user from signing in, recovering an account, or choosing
    // a different workspace after authentication.
    const baseAdmission = agenticStarterAdmission();
    const admission = freezeAdmission(
      withRoles(baseAdmission.principal, ['authenticated']),
      baseAdmission.trustedContext,
    );
    if (path[0] === 'account' && path.length === 1 && request.method === 'GET') {
      return identityJson(identityAccount(admission.principal));
    }
    if (
      path[0] === 'account'
      && path[1] === 'sessions'
      && path.length === 2
      && request.method === 'GET'
    ) {
      return identityJson(identitySessionDevices([
        {
          id: admission.principal.sessionId ?? 'starter-local-session',
          current: true,
          active: true,
          authenticationMethods: [admission.principal.authenticationMethod],
          authenticatedAt: admission.principal.admittedAt,
          ...(admission.principal.expiresAt
            ? { expiresAt: admission.principal.expiresAt }
            : {}),
        },
      ]));
    }
    if (path[0] === 'flows' && path.length === 2 && request.method === 'POST') {
      const flowCapabilities = readIdentityFlowCapabilities();
      if (path[1] === 'recover' && !flowCapabilities.recovery) {
        return identityError(
          'flow_disabled',
          'Password recovery is not currently available for this site.',
          404,
        );
      }
      if (path[1] === 'verify' && !flowCapabilities.verification) {
        return identityError(
          'flow_disabled',
          'Email verification is not currently available for this site.',
          404,
        );
      }
      return identityJson(starterIdentityFlow(path[1]), 201);
    }
    if (
      path[0] === 'flows'
      && path[2] === 'transitions'
      && path.length === 4
      && request.method === 'POST'
    ) {
      return identityJson(
        identitySession(admission.principal),
        200,
        [starterIdentitySessionCookie(request, false)],
      );
    }
    return identityError('invalid_request', 'The identity route does not exist.', 404);
  } catch {
    return identityError(
      'provider_unavailable',
      'The local identity boundary is unavailable.',
      503,
      true,
    );
  }
}

/**
 * Translates Ory's provider-native browser flows into the bounded Archimancy
 * identity protocol used by every generated frontend.
 */
export async function handleAgenticProfileIdentityRequest(
  request: Request,
  profile: AgenticOryIdentityProfile,
  context?: ApplicationIdentityHttpContext,
): Promise<Response> {
  const options = agenticRuntimeOryIdentity(profile);
  const adapter = new OryKratosIdentityAdapter({
    publicUrl: options.publicUrl,
    adminUrl: options.adminUrl,
    issuer: options.issuer,
    ...(options.selfServiceUiPaths ? { selfServiceUiPaths: options.selfServiceUiPaths } : {}),
  });
  const url = effectiveIdentityRequestUrl(request, options.issuer);
  const path = agenticIdentityPath(url, context);
  try {
    const approvalsPath = context?.approvalsPath ?? applicationApprovalsPath;
    if (url.pathname.startsWith(`${approvalsPath}/`)) {
      if (!context?.approvals || !context.approvalBindingSecret) {
        return new Response('Approvals are not served here.', { status: 404, headers: { 'cache-control': 'no-store' } });
      }
      const handleApproval = createOryApprovalRoutes({
        bindingSecret: context.approvalBindingSecret,
        session: async request => (await adapter.authenticateEvidence(request, {
          application: options.application, audience: [url.origin], trustedContext: {},
        }))?.principal.identity.subject,
        signIn: returnTo => `/sign-in?${new URLSearchParams({ returnTo: new URL(returnTo).pathname })}`,
      });
      const result = await handleApproval(request, context.approvals, context);
      if (result) return result;
    }
    const crossOrigin = rejectCrossOriginIdentityRequest(
      request,
      expectedIdentityRequestOrigin(url, options.publicUrl),
    );
    if (crossOrigin) return crossOrigin;
    if (path[0] === 'session' && request.method === 'DELETE') {
      const returnTo = url.searchParams.get('returnTo');
      const result = await adapter.browserLogout(request, {
        returnTo: validateIdentityContinuation(url, returnTo ? { returnTo } : undefined),
        signal: request.signal,
      });
      return identityJson(
        anonymousIdentitySession(),
        200,
        result.setCookie,
      );
    }
    if (path[0] === 'flows' && path.length === 2 && request.method === 'GET') {
      const parsed = parsedOryIdentityFlow(path[1]);
      const flowCapabilities = readIdentityFlowCapabilities();
      if (parsed.kind === 'recover' && !flowCapabilities.recovery) {
        return identityError(
          'flow_disabled',
          'Password recovery is not currently available for this site.',
          404,
        );
      }
      if (parsed.kind === 'verify' && !flowCapabilities.verification) {
        return identityError(
          'flow_disabled',
          'Email verification is not currently available for this site.',
          404,
        );
      }
      const cookie = request.headers.get('cookie') ?? undefined;
      const loaded = await adapter.flow(parsed.kind, parsed.providerFlowId, {
        ...(cookie ? { cookie } : {}),
        signal: request.signal,
      });
      switch (loaded.state) {
        case 'expired':
          return identityError(
            'flow_expired',
            'This form expired. Start again to continue.',
            410,
            true,
            [],
            loaded.setCookie,
          );
        case 'continuity-lost':
          return identityError(
            'continuity_lost',
            'This form lost its browser session. Start again to continue.',
            409,
            true,
            [],
            loaded.setCookie,
          );
        default:
          return identityJson(
            {
              ...oryIdentityFlow(parsed.kind, parsed.providerFlowId, {
                fields: loaded.fields,
                ...(loaded.externalProviders ? { externalProviders: loaded.externalProviders } : {}),
                ...(loaded.oidcOnlyCompletion ? { oidcOnlyCompletion: true } : {}),
                ...(loaded.oidcCompletionProvider ? { oidcCompletionProvider: loaded.oidcCompletionProvider } : {}),
                ...(loaded.messages.length > 0 ? { messages: loaded.messages } : {}),
              }),
              state: loaded.state,
            },
            200,
            loaded.setCookie,
          );
      }
    }
    if (path[0] === 'flows' && path.length === 2 && request.method === 'POST') {
      const kind = agenticIdentityFlowKind(path[1]);
      const flowCapabilities = readIdentityFlowCapabilities();
      if (kind === 'recover' && !flowCapabilities.recovery) {
        return identityError(
          'flow_disabled',
          'Password recovery is not currently available for this site.',
          404,
        );
      }
      if (kind === 'verify' && !flowCapabilities.verification) {
        return identityError(
          'flow_disabled',
          'Email verification is not currently available for this site.',
          404,
        );
      }
      const input = await identityRequestObject(request);
      if (kind === 'recover' || kind === 'verify') {
        const limited = checkAnonymousIdentityFlowRateLimit(request, typeof input.email === 'string' ? input.email : undefined);
        if (limited) return limited;
      }
      const cookie = request.headers.get('cookie') ?? undefined;
      const started = await adapter.beginBrowserFlow(kind, {
        returnTo: validateIdentityContinuation(url, input.continuation),
        ...(cookie ? { cookie } : {}),
        signal: request.signal,
      });
      const initialEmail = (kind === 'recover' || kind === 'verify') && typeof input.email === 'string' && input.email.trim()
        ? input.email.trim()
        : undefined;
      if (initialEmail) {
        const startCookieHeader = mergeCookieHeaders(cookie, started.setCookie);
        const submitted = await adapter.submitFlow(
          kind,
          started.providerFlowId,
          { method: 'code', email: initialEmail },
          {
            ...(startCookieHeader ? { cookie: startCookieHeader } : {}),
            signal: request.signal,
          },
        );
        const combinedCookies = [...started.setCookie, ...submitted.setCookie];
        const continuationUri = sanitizePublicFlowContinuationUri(
          submitted.redirectUri,
          kind,
          started.providerFlowId,
          options.publicUrl,
          options.issuer,
          false,
          options.selfServiceUiPaths,
        );
        if (submitted.state === 'rejected') {
          return identityError(
            'invalid_request',
            submitted.messages.find(message => message.severity === 'error' && !message.field)?.text
              ?? 'Check the highlighted details and try again.',
            400,
            false,
            submitted.messages,
            combinedCookies,
          );
        }
        return identityJson(
          {
            ...oryIdentityFlow(kind, started.providerFlowId, {
              ...(continuationUri ? { continuationUri } : {}),
              fields: submitted.fields,
              messages: submitted.messages,
            }),
            state: submitted.state,
          },
          201,
          combinedCookies,
        );
      }
      const continuationUri = sanitizePublicFlowContinuationUri(
        started.redirectUri,
        kind,
        started.providerFlowId,
        options.publicUrl,
        options.issuer,
        false,
        options.selfServiceUiPaths,
      );
      return identityJson(
        oryIdentityFlow(kind, started.providerFlowId, {
          ...(continuationUri ? { continuationUri } : {}),
          fields: started.fields,
          ...(started.externalProviders ? { externalProviders: started.externalProviders } : {}),
          ...(started.oidcOnlyCompletion ? { oidcOnlyCompletion: true } : {}),
          ...(started.oidcCompletionProvider ? { oidcCompletionProvider: started.oidcCompletionProvider } : {}),
        }),
        201,
        started.setCookie,
      );
    }
    if (
      path[0] === 'flows'
      && path[2] === 'transitions'
      && path.length === 4
      && request.method === 'POST'
    ) {
      const parsed = parsedOryIdentityFlow(path[1]);
      const transition = requiredIdentitySegment(path[3]);
      const flowCapabilities = readIdentityFlowCapabilities();
      if (parsed.kind === 'recover' && !flowCapabilities.recovery) {
        return identityError(
          'flow_disabled',
          'Password recovery is not currently available for this site.',
          404,
        );
      }
      if (parsed.kind === 'verify' && !flowCapabilities.verification) {
        return identityError(
          'flow_disabled',
          'Email verification is not currently available for this site.',
          404,
        );
      }
      if ((parsed.kind === 'recover' || parsed.kind === 'verify') && transition !== 'code' && transition !== 'link') {
        return identityError(
          'invalid_request',
          `Identity transition ${JSON.stringify(transition)} is not supported for this flow.`,
          400,
        );
      }
      const input = identityTransitionInput(await identityRequestObject(request), parsed.kind);
      if (parsed.kind === 'recover' || parsed.kind === 'verify') {
        const limited = checkAnonymousIdentityFlowRateLimit(request, input.email);
        if (limited) return limited;
      }
      const cookie = request.headers.get('cookie') ?? undefined;
      const result = await adapter.submitFlow(
        parsed.kind,
        parsed.providerFlowId,
        { ...input, method: transition },
        {
          ...(cookie ? { cookie } : {}),
          signal: request.signal,
        },
      );
      const continuationUri = sanitizePublicFlowContinuationUri(
        result.redirectUri,
        parsed.kind === 'recover' && result.state === 'complete' ? 'settings' : parsed.kind,
        parsed.providerFlowId,
        options.publicUrl,
        options.issuer,
        parsed.kind === 'login' || parsed.kind === 'register',
        options.selfServiceUiPaths,
      );
      switch (result.state) {
        case 'rejected':
          return identityError(
            'invalid_request',
            result.messages.find(message => message.severity === 'error' && !message.field)?.text
              ?? 'Check the highlighted details and try again.',
            400,
            false,
            result.messages,
            result.setCookie,
          );
        case 'expired':
          return identityError(
            'flow_expired',
            'This form expired. Submit it again to continue.',
            410,
            true,
            [],
            result.setCookie,
          );
        case 'continuity-lost':
          return identityError(
            'continuity_lost',
            'This form lost its browser session. Submit it again to continue.',
            409,
            true,
            [],
            result.setCookie,
          );
        default:
          return identityJson(
            {
              ...oryIdentityFlow(parsed.kind, parsed.providerFlowId, {
                ...(continuationUri ? { continuationUri } : {}),
                fields: result.fields,
                ...(result.externalProviders ? { externalProviders: result.externalProviders } : {}),
                ...(result.oidcOnlyCompletion ? { oidcOnlyCompletion: true } : {}),
                ...(result.oidcCompletionProvider ? { oidcCompletionProvider: result.oidcCompletionProvider } : {}),
                messages: result.messages,
              }),
              state: result.state,
            },
            200,
            result.setCookie,
          );
      }
    }
    if (path[0] === 'account' && path.length === 1 && request.method === 'GET') {
      return identityJson(identityAccountFromOry(await adapter.session(request)));
    }
    if (
      path[0] === 'account'
      && path[1] === 'sessions'
      && path.length === 2
      && request.method === 'GET'
    ) {
      const current = await adapter.session(request);
      const sessions = await adapter.identitySessions(current.identity.subject);
      return identityJson(identitySessionDevices(sessions.map((session) => ({
        ...session,
        current: session.id === current.sessionId,
      }))));
    }
    if (path[0] === 'account' && path[1] === 'sessions' && path.length === 2 && request.method === 'DELETE') {
      const current = await adapter.session(request);
      if (!current.sessionId?.trim()) {
        return identityError('authentication_required', 'A current session is required.', 401);
      }
      const revoked = await adapter.revokeOtherSessions(current.identity.subject, current.sessionId, 'user-requested revoke other sessions');
      return identityJson(identitySessionDevices(revoked.remainingSessions.map((session) => ({ ...session, current: session.id === current.sessionId }))));
    }
    if (
      path[0] === 'account'
      && path[1] === 'sessions'
      && path.length === 3
      && request.method === 'DELETE'
    ) {
      const current = await adapter.session(request);
      const sessions = await adapter.identitySessions(current.identity.subject);
      const target = requiredIdentitySegment(path[2]);
      if (!sessions.some((session) => session.id === target)) {
        return identityError(
          'invalid_request',
          'The identity session does not exist.',
          404,
        );
      }
      await adapter.revokeSession(target, 'user-requested session revocation');
      return identityJson(identitySessionDevices(
        sessions
          .filter((session) => session.id !== target)
          .map((session) => ({
            ...session,
            current: session.id === current.sessionId,
          })),
      ));
    }
    if (
      path[0] === 'account'
      && path[1] === 'mfa'
      && path.length === 2
      && request.method === 'POST'
    ) {
      const body = await identityRequestObject(request);
      const method = agenticMfaMethod(body.method);
      const cookie = request.headers.get('cookie') ?? undefined;
      const started = await adapter.beginBrowserFlow('settings', {
        ...(cookie ? { cookie } : {}),
        aal: 'aal2',
        returnTo: validateIdentityContinuation(url, body.continuation),
        signal: request.signal,
      });
      return identityJson({
        protocol: applicationIdentityHttpProtocol,
        kind: 'mfa-enrollment',
        id: oryIdentityFlowId('settings', started.providerFlowId),
        method,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        setup: { challenge: started.redirectUri },
      }, 201, started.setCookie);
    }
    return identityError('invalid_request', 'The identity route does not exist.', 404);
  } catch (error) {
    const status = error && typeof error === 'object'
      ? Reflect.get(error, 'status')
      : undefined;
    const providerErrorId = error && typeof error === 'object'
      ? Reflect.get(error, 'providerErrorId')
      : undefined;
    if (error instanceof AgenticIdentityContinuationError) {
      return identityError('invalid_request', 'The identity continuation is invalid.', 400);
    }
    if (error instanceof AgenticIdentityInputError) {
      return identityError('invalid_request', error.message, 400);
    }
    if (providerErrorId === 'self_service_flow_disabled') {
      return identityError(
        'flow_disabled',
        'This action is not currently available for this site.',
        404,
      );
    }
    if (status === 401) {
      return identityError('authentication_required', 'Authentication is required.', 401);
    }
    if (status === 400 || status === 403 || status === 404) {
      // A provider refusal of a well-formed request (for example a return
      // address outside its allowed list) is a configuration fault the
      // person cannot fix by retrying.
      return identityError(
        'invalid_request',
        'The identity provider refused this request.',
        400,
      );
    }
    return identityError(
      'provider_unavailable',
      'The identity provider is unavailable.',
      503,
      true,
    );
  }
}

function normalizedIdentityBasePrefix(
  context?: Pick<ApplicationIdentityHttpContext, 'basePath' | 'identityBasePath'>,
): string | undefined {
  const explicit = context?.identityBasePath?.trim().replace(/^\/+|\/+$/gu, '');
  if (explicit) return `/${explicit}/`;
  const basePath = context?.basePath?.trim().replace(/^\/+|\/+$/gu, '');
  if (basePath) return `/${basePath}/identity/`;
  return undefined;
}

function agenticIdentityPath(
  url: URL,
  context?: Pick<ApplicationIdentityHttpContext, 'basePath' | 'identityBasePath'>,
): readonly string[] {
  const prefixes = ['/__archimancy/v1/identity/'];
  const configured = normalizedIdentityBasePrefix(context);
  if (configured) prefixes.push(configured);
  for (const prefix of prefixes) {
    if (url.pathname.startsWith(prefix)) {
      return url.pathname.slice(prefix.length).split('/').filter(Boolean)
        .map(decodeURIComponent);
    }
  }
  return [];
}

function readIdentityFlowCapabilities(): {
  readonly recovery: boolean;
  readonly verification: boolean;
} {
  // @environment runtime ARCHIMANCY_IDENTITY_RECOVERY_ENABLED
  const recovery = process.env.ARCHIMANCY_IDENTITY_RECOVERY_ENABLED !== 'false';
  // @environment runtime ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED
  const verification = process.env.ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED !== 'false';
  return { recovery, verification };
}

function readExplicitIdentityFlowCapabilities(): {
  readonly recovery?: boolean;
  readonly verification?: boolean;
} {
  const parseEnvBool = (value: string | undefined): boolean | undefined =>
    value === 'true' ? true : value === 'false' ? false : undefined;
  const recovery = parseEnvBool(process.env.ARCHIMANCY_IDENTITY_RECOVERY_ENABLED);
  const verification = parseEnvBool(process.env.ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED);
  return {
    ...(recovery !== undefined ? { recovery } : {}),
    ...(verification !== undefined ? { verification } : {}),
  };
}

function identitySession(
  principal: ApplicationPrincipal,
  trustedContext: Readonly<Record<string, JsonValue>> = {},
): ApplicationIdentitySessionView {
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'session',
    authenticated: true,
    principal: {
      id: principal.id,
      identity: principal.identity,
      kind: principal.kind,
      authenticationMethod: principal.authenticationMethod,
      audience: [...principal.audience],
      admittedAt: principal.admittedAt,
      ...(principal.expiresAt ? { expiresAt: principal.expiresAt } : {}),
      ...(principal.sessionId ? { sessionId: principal.sessionId } : {}),
    },
    assurance: [],
    capabilities: {
      workspaceAdministration:
        principal.roles?.includes('workspace-owner') === true
        || principal.roles?.includes('workspace-administrator') === true,
      applicationOperations:
        principal.roles?.includes('application-operator') === true,
      workspaceSelection:
        typeof trustedContext.workspaceId === 'string' ? 'admitted' : 'none',
      ...readExplicitIdentityFlowCapabilities(),
    },
  };
}

function anonymousIdentitySession(): ApplicationIdentitySessionView {
  const flowCapabilities = readExplicitIdentityFlowCapabilities();
  const hasFlowFlags = flowCapabilities.recovery !== undefined || flowCapabilities.verification !== undefined;
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'session',
    authenticated: false,
    assurance: [],
    ...(hasFlowFlags
      ? {
          capabilities: {
            workspaceAdministration: false,
            applicationOperations: false,
            workspaceSelection: 'none',
            ...flowCapabilities,
          },
        }
      : {}),
  };
}

function identityAccount(
  principal: ApplicationPrincipal,
): ApplicationIdentityAccountView {
  const flowCapabilities = readIdentityFlowCapabilities();
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'account',
    identity: principal.identity,
    authenticationMethods: [principal.authenticationMethod],
    assurance: [],
    mfa: [],
    capabilities: {
      verification: flowCapabilities.verification,
      recovery: flowCapabilities.recovery,
      mfaEnrollment: false,
      sessionRevocation: false,
    },
  };
}

function identityAccountFromOry(
  session: Awaited<ReturnType<OryKratosIdentityAdapter['session']>>,
): ApplicationIdentityAccountView {
  const flowCapabilities = readIdentityFlowCapabilities();
  const methods = session.authenticationMethod.replace(/^ory:/u, '')
    .split('+')
    .filter(Boolean);
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'account',
    identity: session.identity,
    ...(session.contact ? { contact: session.contact } : {}),
    authenticationMethods: methods,
    assurance: [...session.assurance],
    capabilities: {
      verification: flowCapabilities.verification,
      recovery: flowCapabilities.recovery,
      mfaEnrollment: true,
      sessionRevocation: true,
    },
    mfa: methods
      .filter((method) => method === 'totp' || method === 'webauthn')
      .map((method) => ({
        id: `${session.sessionId}:${method}`,
        kind: method,
        label: method === 'totp' ? 'Authenticator app' : 'Security key',
        ...(session.authenticatedAt
          ? { createdAt: session.authenticatedAt }
          : {}),
      })),
  };
}

function identitySessionDevices(
  items: readonly ApplicationIdentitySessionDeviceView[],
): {
  readonly protocol: typeof applicationIdentityHttpProtocol;
  readonly kind: 'session-device-list';
  readonly items: readonly ApplicationIdentitySessionDeviceView[];
} {
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'session-device-list',
    items,
  };
}

function starterIdentityFlow(kindValue: string | undefined): ApplicationIdentityFlowView {
  const kind = agenticIdentityFlowKind(kindValue);
  const now = new Date();
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'flow',
    id: `starter~${kind}`,
    flowKind: kind,
    state: 'active',
    allowedTransitions: ['password'],
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
  };
}

function oryIdentityFlow(
  kind: 'register' | 'login' | 'verify' | 'recover' | 'settings',
  providerFlowId: string,
  options: {
    readonly continuationUri?: string;
    readonly fields?: readonly ApplicationIdentityFlowField[];
    readonly externalProviders?: readonly ApplicationIdentityExternalProviderView[];
    readonly oidcOnlyCompletion?: boolean;
    readonly oidcCompletionProvider?: string;
    readonly messages?: readonly ApplicationIdentityFlowMessage[];
  } = {},
): ApplicationIdentityFlowView {
  const { continuationUri, fields, externalProviders, oidcOnlyCompletion, oidcCompletionProvider, messages } = options;
  const now = new Date();
  const allowedTransitions = kind === 'verify' || kind === 'recover'
    ? ['code', 'link']
    : kind === 'settings'
      ? ['password', 'profile']
      : oidcOnlyCompletion
        ? ['oidc']
        : externalProviders && externalProviders.length > 0
          ? ['password', 'code', 'webauthn', 'oidc']
          : ['password', 'code', 'webauthn'];
  return {
    protocol: applicationIdentityHttpProtocol,
    kind: 'flow',
    id: oryIdentityFlowId(kind, providerFlowId),
    flowKind: kind === 'settings' ? 'login' : kind,
    state: 'active',
    allowedTransitions,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
    ...(continuationUri ? { continuationUri } : {}),
    ...(fields && fields.length > 0 ? { fields } : {}),
    ...(externalProviders && externalProviders.length > 0 ? { externalProviders } : {}),
    ...(oidcOnlyCompletion && oidcCompletionProvider ? { oidcCompletionProvider } : {}),
    ...(messages && messages.length > 0 ? { messages } : {}),
  };
}

function oryIdentityFlowId(kind: string, providerFlowId: string): string {
  return `${kind}~${providerFlowId}`;
}

function parsedOryIdentityFlow(value: string | undefined): {
  readonly kind: 'register' | 'login' | 'verify' | 'recover' | 'settings';
  readonly providerFlowId: string;
} {
  const [kindValue, providerFlowId, ...rest] =
    requiredIdentitySegment(value).split('~');
  if (rest.length > 0 || !providerFlowId) {
    throw new Error('Identity flow reference is malformed.');
  }
  const kind = kindValue === 'settings'
    ? 'settings'
    : agenticIdentityFlowKind(kindValue);
  return { kind, providerFlowId };
}

function agenticIdentityFlowKind(
  value: string | undefined,
): 'register' | 'login' | 'verify' | 'recover' {
  if (
    value === 'register'
    || value === 'login'
    || value === 'verify'
    || value === 'recover'
  ) return value;
  throw new Error('Identity flow kind is invalid.');
}

function agenticMfaMethod(
  value: unknown,
): 'totp' | 'webauthn' | 'recovery-code' | 'provider' {
  if (
    value === 'totp'
    || value === 'webauthn'
    || value === 'recovery-code'
    || value === 'provider'
  ) return value;
  throw new Error('MFA method is invalid.');
}

function requiredIdentitySegment(value: string | undefined): string {
  if (!value?.trim() || value.length > 512) {
    throw new Error('Identity path segment is invalid.');
  }
  return value;
}

function isMutatingIdentityRequest(request: Request): boolean {
  return (
    request.method === 'POST'
    || request.method === 'PUT'
    || request.method === 'PATCH'
    || request.method === 'DELETE'
  );
}

function rejectCrossOriginIdentityRequest(
  request: Request,
  expectedOrigin: string,
): Response | undefined {
  if (!isMutatingIdentityRequest(request)) return undefined;
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== expectedOrigin) {
    return identityError(
      'authorization_required',
      'Cross-origin identity requests are not allowed.',
      403,
    );
  }
  return undefined;
}

function expectedIdentityRequestOrigin(url: URL, publicUrl: string): string {
  try {
    const parsed = new URL(publicUrl);
    if (parsed.protocol === 'https:' && parsed.host === url.host) return parsed.origin;
  } catch {
    // Fall back to the effective request URL origin when publicUrl is unparseable.
  }
  return url.origin;
}

function effectiveIdentityRequestUrl(request: Request, issuer: string): URL {
  const url = new URL(request.url);
  if (url.protocol === 'http:') {
    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (forwardedProto === 'https') {
      try {
        const issuerUrl = new URL(issuer);
        if (issuerUrl.protocol === 'https:' && issuerUrl.host === url.host) {
          url.protocol = 'https:';
        }
      } catch {
        // Keep the parsed request URL if issuer cannot be parsed.
      }
    }
  }
  return url;
}

function validateIdentityContinuation(
  requestUrl: URL,
  value: unknown,
): string {
  if (value === undefined) return requestUrl.origin;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgenticIdentityContinuationError('Identity continuation must be an object.');
  }
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'returnTo')) {
    throw new AgenticIdentityContinuationError('Identity continuation contains an unsupported field.');
  }
  const returnTo = (value as ApplicationIdentityContinuation).returnTo;
  if (
    typeof returnTo !== 'string'
    || returnTo.length === 0
    || returnTo.length > 4096
    || [...returnTo].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || codePoint === 0x7f || character === '\\';
    })
    || !returnTo.startsWith('/')
    || returnTo.startsWith('//')
  ) {
    throw new AgenticIdentityContinuationError('Identity continuation must be a bounded local route.');
  }
  let destination: URL;
  try {
    destination = new URL(returnTo, requestUrl.origin);
  } catch {
    throw new AgenticIdentityContinuationError('Identity continuation is malformed.');
  }
  let decodedPath: string;
  let decodedSearch: string;
  let decodedHash: string;
  try {
    decodedPath = decodeURIComponent(destination.pathname);
    decodedSearch = decodeURIComponent(destination.search);
    decodedHash = decodeURIComponent(destination.hash);
  } catch {
    throw new AgenticIdentityContinuationError('Identity continuation is malformed.');
  }
  const containsForbiddenCharacter = (value: string): boolean => [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f || character === '\\';
  });
  if (
    destination.origin !== requestUrl.origin
    || destination.username
    || destination.password
    || destination.protocol !== requestUrl.protocol
    || containsForbiddenCharacter(decodedPath)
    || containsForbiddenCharacter(decodedSearch)
    || containsForbiddenCharacter(decodedHash)
    || decodedPath.startsWith('//')
  ) {
    throw new AgenticIdentityContinuationError('Identity continuation must remain same-origin.');
  }
  return destination.toString();
}

class AgenticIdentityContinuationError extends Error {
  readonly status = 400;
}

class AgenticIdentityInputError extends Error {
  readonly status = 400;
}

async function identityRequestObject(
  request: Request,
): Promise<Readonly<Record<string, unknown>>> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > 128 * 1024) {
    throw new Error('Identity request is too large.');
  }
  if (bytes.byteLength === 0) return {};
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Identity request must be an object.');
  }
  // typecast: the object/array check proves a JSON record.
  return value as Readonly<Record<string, unknown>>;
}

/**
 * Reads the provider-neutral transition input. Only the protocol's own
 * fields cross to the provider adapter; anything else is refused.
 */
function mergeCookieHeaders(
  existing: string | undefined,
  setCookies: readonly string[],
): string | undefined {
  const pairs = new Map<string, string>();
  if (existing) {
    for (const part of existing.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) pairs.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  for (const header of setCookies) {
    const first = header.split(';', 1)[0] ?? '';
    const idx = first.indexOf('=');
    if (idx > 0) pairs.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
  }
  if (pairs.size === 0) return undefined;
  return [...pairs.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

const defaultIdentityUiPaths: Readonly<Record<'register' | 'login' | 'verify' | 'recover' | 'settings', string>> = {
  login: '/sign-in',
  register: '/sign-up',
  recover: '/recover',
  verify: '/verify',
  settings: '/account',
};

function sanitizePublicFlowContinuationUri(
  rawUri: string | undefined,
  kind: 'register' | 'login' | 'verify' | 'recover' | 'settings',
  providerFlowId: string,
  publicUrl: string,
  issuer: string,
  allowExternalRedirect = false,
  uiPaths?: Partial<Readonly<Record<'register' | 'login' | 'verify' | 'recover' | 'settings', string>>>,
): string | undefined {
  if (!rawUri) return undefined;
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return undefined;
  let parsed: URL;
  let issuerOrigin: string | undefined;
  try {
    parsed = new URL(trimmed, issuer);
    issuerOrigin = new URL(issuer).origin;
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  let isInternal = parsed.pathname.startsWith('/self-service/')
    && (trimmed.startsWith('/self-service/') || parsed.origin === issuerOrigin);
  if (!isInternal) {
    try {
      const publicOrigin = new URL(publicUrl).origin;
      // Only treat `publicUrl` as internal when distinct from the browser issuer origin.
      if (parsed.origin === publicOrigin && publicOrigin !== issuerOrigin) isInternal = true;
    } catch {
      // Ignore malformed publicUrl.
    }
  }
  if (!isInternal && !(issuerOrigin && parsed.origin === issuerOrigin)) {
    const host = parsed.hostname.toLowerCase();
    isInternal = host.endsWith('.svc')
      || host.endsWith('.svc.cluster.local')
      || host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]';
  }
  if (!isInternal) {
    if (allowExternalRedirect && parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return issuerOrigin && parsed.origin === issuerOrigin ? parsed.toString() : undefined;
  }
  const path = uiPaths?.[kind] ?? defaultIdentityUiPaths[kind];
  const target = new URL(path, `${issuer.replace(/\/+$/u, '')}/`);
  const flowId = parsed.searchParams.get('flow') ?? parsed.searchParams.get('id') ?? providerFlowId;
  if (flowId) target.searchParams.set('flow', flowId);
  return target.toString();
}

function identityTransitionInput(
  value: Readonly<Record<string, unknown>>,
  kind: 'register' | 'login' | 'verify' | 'recover' | 'settings',
): ApplicationIdentityTransitionInput {
  const allowedKeys = kind === 'recover' || kind === 'verify'
    ? new Set(['email', 'code'])
    : new Set(['identifier', 'password', 'provider', 'traits']);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new AgenticIdentityInputError(`Identity transition field ${JSON.stringify(key)} is not supported.`);
    }
  }
  const text = (field: 'identifier' | 'password' | 'email' | 'code' | 'provider', maxLength = 4_096): string | undefined => {
    const candidate = value[field];
    if (candidate === undefined) return undefined;
    if (typeof candidate !== 'string' || candidate.length > maxLength) {
      throw new AgenticIdentityInputError(`Identity transition ${field} must be text.`);
    }
    return candidate;
  };
  const identifier = text('identifier');
  const password = text('password');
  const email = text('email');
  const code = text('code', 128);
  const provider = text('provider', 128);
  if (provider !== undefined && (!provider.trim() || !/^[a-z0-9][a-z0-9_-]{0,62}$/iu.test(provider.trim()))) {
    throw new AgenticIdentityInputError('Identity transition provider must be a valid provider identifier.');
  }
  const traits = value.traits;
  if (traits !== undefined && (!traits || typeof traits !== 'object' || Array.isArray(traits))) {
    throw new AgenticIdentityInputError('Identity transition traits must be an object.');
  }
  return {
    ...(identifier !== undefined ? { identifier } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(provider !== undefined ? { provider: provider.trim() } : {}),
    // JSON round-tripping drops prototypes and non-JSON values before the
    // provider validates the traits against the identity schema.
    ...(traits !== undefined ? { traits: JSON.parse(JSON.stringify(traits)) as Readonly<Record<string, unknown>> } : {}),
  };
}

interface IdentityFlowRateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

interface IdentityFlowRateLimiter {
  consume(key: string): IdentityFlowRateLimitDecision;
  clear(): void;
}

const defaultIdentityFlowRateLimitMaxRequests = 10;
const defaultIdentityFlowEmailRateLimitMaxRequests = 5;
const defaultIdentityFlowRateLimitWindowMs = 60_000;
const defaultIdentityFlowRateLimitMaxEntries = 10_000;

function createIdentityFlowRateLimiter(options: {
  readonly maxRequests?: number;
  readonly windowMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
} = {}): IdentityFlowRateLimiter {
  const maxRequests = Math.max(1, options.maxRequests ?? defaultIdentityFlowRateLimitMaxRequests);
  const windowMs = Math.max(1_000, options.windowMs ?? defaultIdentityFlowRateLimitWindowMs);
  const maxEntries = Math.max(1, options.maxEntries ?? defaultIdentityFlowRateLimitMaxEntries);
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, { count: number; resetAtMs: number }>();

  const prune = (timestamp: number): void => {
    for (const [key, entry] of entries) {
      if (entry.resetAtMs <= timestamp) entries.delete(key);
    }
    while (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    consume(key: string): IdentityFlowRateLimitDecision {
      const timestamp = now();
      const existing = entries.get(key);
      if (existing && existing.resetAtMs > timestamp) {
        if (existing.count >= maxRequests) {
          return {
            allowed: false,
            retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - timestamp) / 1_000)),
          };
        }
        existing.count += 1;
        return { allowed: true, retryAfterSeconds: 0 };
      }
      if (existing) entries.delete(key);
      if (entries.size >= maxEntries) prune(timestamp);
      entries.set(key, { count: 1, resetAtMs: timestamp + windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    },
    clear(): void {
      entries.clear();
    },
  };
}

const anonymousIdentityFlowIpRateLimiter = createIdentityFlowRateLimiter({
  maxRequests: defaultIdentityFlowRateLimitMaxRequests,
});
const anonymousIdentityFlowEmailRateLimiter = createIdentityFlowRateLimiter({
  maxRequests: defaultIdentityFlowEmailRateLimitMaxRequests,
});

function identityClientAddressKey(request: Request): string {
  // Append-only reverse proxies (ALB, Envoy, Ingress) append the real client IP
  // as the rightmost hop; leftmost entries are client-spoofable.
  const forwarded = request.headers.get('x-forwarded-for')
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
  const realIp = request.headers.get('x-real-ip')?.trim();
  const address = (forwarded || realIp || 'unknown').toLowerCase().slice(0, 128);
  return `ip:${address}`;
}

function checkAnonymousIdentityFlowRateLimit(request: Request, email?: string): Response | undefined {
  const ipDecision = anonymousIdentityFlowIpRateLimiter.consume(identityClientAddressKey(request));
  if (!ipDecision.allowed) {
    return identityError(
      'rate_limited',
      'Too many requests. Please wait before trying again.',
      429,
      true,
      [],
      [],
      ipDecision.retryAfterSeconds,
    );
  }
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) {
    const emailDigest = createHash('sha256').update(normalizedEmail).digest('hex').slice(0, 32);
    const emailDecision = anonymousIdentityFlowEmailRateLimiter.consume(`email:${emailDigest}`);
    if (!emailDecision.allowed) {
      return identityError(
        'rate_limited',
        'Too many requests. Please wait before trying again.',
        429,
        true,
        [],
        [],
        emailDecision.retryAfterSeconds,
      );
    }
  }
  return undefined;
}

function identityJson(
  value: unknown,
  status = 200,
  cookies: readonly string[] = [],
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...extraHeaders,
  });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(value), { status, headers });
}

function identityError(
  code:
    | 'invalid_request'
    | 'authentication_required'
    | 'authorization_required'
    | 'flow_disabled'
    | 'flow_expired'
    | 'continuity_lost'
    | 'rate_limited'
    | 'provider_unavailable',
  message: string,
  status: number,
  retryable = false,
  messages: readonly ApplicationIdentityFlowMessage[] = [],
  cookies: readonly string[] = [],
  retryAfterSeconds?: number,
): Response {
  return identityJson({
    protocol: applicationIdentityHttpProtocol,
    kind: 'error',
    code,
    message,
    retryable,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    ...(messages.length > 0 ? { messages } : {}),
  } satisfies ApplicationIdentityPublicError, status, cookies,
  retryAfterSeconds !== undefined ? { 'retry-after': String(retryAfterSeconds) } : {});
}

function selectedWorkspaceId(request: Request): string | undefined {
  const cookie = request.headers.get('cookie');
  if (!cookie) return undefined;
  for (const pair of cookie.split(';')) {
    const separator = pair.indexOf('=');
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== agenticWorkspaceCookieName) {
      continue;
    }
    const encoded = pair.slice(separator + 1).trim();
    if (!encoded) return undefined;
    let value: string;
    try {
      value = decodeURIComponent(encoded);
    } catch {
      throw new AgenticWorkspaceSelectorError(
        'Agentic workspace selector cookie is malformed.',
      );
    }
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new AgenticWorkspaceSelectorError(
        'Agentic workspace selector must be a UUID.',
      );
    }
    return value.toLowerCase();
  }
  return undefined;
}

const starterIdentitySignedOutCookieName = 'archimancy_starter_signed_out';

function starterIdentitySignedOut(request: Request): boolean {
  return requestCookie(request, starterIdentitySignedOutCookieName) === '1';
}

function requestCookie(request: Request, name: string): string | undefined {
  const cookie = request.headers.get('cookie');
  if (!cookie) return undefined;
  for (const pair of cookie.split(';')) {
    const separator = pair.indexOf('=');
    if (separator < 0 || pair.slice(0, separator).trim() !== name) continue;
    return pair.slice(separator + 1).trim();
  }
  return undefined;
}

function starterIdentitySessionCookie(request: Request, signedOut: boolean): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${starterIdentitySignedOutCookieName}=${signedOut ? '1' : ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${signedOut ? 31_536_000 : 0}${secure}`;
}

function isApplicationIdentitySessionRequest(
  request: Request,
  context?: Pick<ApplicationIdentityHttpContext, 'basePath' | 'identityBasePath'>,
): boolean {
  if (request.method !== 'GET') return false;
  const pathname = new URL(request.url).pathname;
  if (pathname === '/__archimancy/v1/identity/session') return true;
  const configured = normalizedIdentityBasePrefix(context);
  if (configured) return pathname === `${configured}session`;
  return /^\/(?:[a-z0-9][a-z0-9._-]*\/)+identity\/session$/iu.test(pathname);
}

function withRoles<T extends { readonly roles?: readonly string[] }>(
  principal: T,
  additional: readonly string[],
): T {
  return Object.freeze({
    ...principal,
    roles: Object.freeze([
      ...new Set([...(principal.roles ?? []), ...additional]),
    ]),
  });
}

function freezeAdmission(
  principal: ApplicationPrincipal,
  trustedContext: Readonly<Record<string, JsonValue>>,
): ApplicationRequestAdmission {
  const frozenContext = Object.freeze({ ...trustedContext });
  return Object.freeze({
    principal: Object.freeze({
      ...principal,
      trustedContextDigest: digestTrustedContext(frozenContext),
    }),
    trustedContext: frozenContext,
  });
}

function digestTrustedContext(
  value: Readonly<Record<string, JsonValue>>,
): string {
  return createHash('sha256').update(canonicalJsonV1String(value)).digest('hex');
}

function requiredEnv(name: string, message: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(message);
  return value;
}

type AgenticSelfServiceUiPaths = Partial<Readonly<Record<'register' | 'login' | 'verify' | 'recover' | 'settings', string>>>;

function readInstallationSelfServiceUiPaths(value: unknown): AgenticSelfServiceUiPaths | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const mapping: Readonly<Record<string, 'register' | 'login' | 'verify' | 'recover' | 'settings'>> = {
    login: 'login',
    register: 'register',
    registration: 'register',
    recover: 'recover',
    recovery: 'recover',
    verify: 'verify',
    verification: 'verify',
    settings: 'settings',
  };
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const kind = mapping[rawKey];
    if (!kind || typeof rawValue !== 'string') continue;
    const trimmed = rawValue.trim();
    if (
      !trimmed.startsWith('/')
      || trimmed.startsWith('//')
      || trimmed.startsWith('/\\')
      || /[\s?#]/u.test(trimmed)
      || trimmed.split('/').includes('..')
      || /%2f/iu.test(trimmed)
    ) continue;
    result[kind] = trimmed;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function agenticRuntimeOryIdentity(
  profile: AgenticOryIdentityProfile,
): {
  readonly application: string;
  readonly publicUrl: string;
  readonly adminUrl: string;
  readonly issuer: string;
  readonly selfServiceUiPaths?: AgenticSelfServiceUiPaths;
} {
  // @environment runtime ARCHIMANCY_APPLICATION_NAME: written into each workload by the deploy target.
  const application = process.env.ARCHIMANCY_APPLICATION_NAME?.trim();
  if (!application) {
    throw new Error(
      'Agentic Ory identity requires ARCHIMANCY_APPLICATION_NAME.',
    );
  }
  if (profile === 'starter') {
    return agenticStarterRuntimeOryIdentity(application);
  }
  // @environment runtime ARCHIMANCY_INSTALLATION_SPEC: written into each workload by the deploy target.
  const installation = process.env.ARCHIMANCY_INSTALLATION_SPEC;
  if (!installation) {
    throw new Error(
      'Agentic Ory identity requires ARCHIMANCY_INSTALLATION_SPEC.',
    );
  }
  const decoded = JSON.parse(installation) as {
    readonly name?: unknown;
    readonly profile?: unknown;
    readonly providers?: {
      readonly identity?: {
        readonly kind?: unknown;
        readonly issuer?: unknown;
        readonly publicUrl?: unknown;
        readonly adminUrl?: unknown;
        readonly selfServiceUiPaths?: unknown;
      };
    };
  };
  if (typeof decoded.name !== 'string' || !decoded.name.trim()) {
    throw new Error(
      'Agentic Ory identity requires a non-empty installation name.',
    );
  }
  if (decoded.profile !== profile) {
    throw new Error(
      `Agentic ${profile} identity received installation profile ${JSON.stringify(decoded.profile)}.`,
    );
  }
  if (profile === 'external') {
    const identity = decoded.providers?.identity;
    if (
      identity?.kind !== 'ory'
      || typeof identity.issuer !== 'string'
      || typeof identity.publicUrl !== 'string'
      || typeof identity.adminUrl !== 'string'
      || !identity.issuer.trim()
      || !identity.publicUrl.trim()
      || !identity.adminUrl.trim()
    ) {
      throw new Error(
        'Agentic external Ory identity requires issuer, publicUrl, and adminUrl.',
      );
    }
    const selfServiceUiPaths = readInstallationSelfServiceUiPaths(identity.selfServiceUiPaths);
    return {
      application,
      issuer: identity.issuer.trim(),
      publicUrl: identity.publicUrl.trim(),
      adminUrl: identity.adminUrl.trim(),
      ...(selfServiceUiPaths ? { selfServiceUiPaths } : {}),
    };
  }
  // @environment runtime ARCHIMANCY_NAMESPACE: written into each workload by the deploy target.
  const namespace = process.env.ARCHIMANCY_NAMESPACE?.trim();
  if (!namespace) {
    throw new Error('Agentic Ory identity requires ARCHIMANCY_NAMESPACE.');
  }
  const name = `${application}-identity`;
  const issuer = decoded.providers?.identity?.issuer;
  if (typeof issuer !== 'string' || !issuer.trim()) {
    throw new Error(
      'Agentic dedicated Ory identity requires providers.identity.issuer.',
    );
  }
  const selfServiceUiPaths = readInstallationSelfServiceUiPaths(decoded.providers?.identity?.selfServiceUiPaths);
  const publicUrl =
    `http://${name}-kratos-public.${namespace}.svc.cluster.local`;
  return {
    application,
    publicUrl,
    adminUrl:
      `http://${name}-kratos-admin.${namespace}.svc.cluster.local`,
    issuer: issuer.trim(),
    ...(selfServiceUiPaths ? { selfServiceUiPaths } : {}),
  };
}

function agenticStarterRuntimeOryIdentity(application: string): {
  readonly application: string;
  readonly publicUrl: string;
  readonly adminUrl: string;
  readonly issuer: string;
} {
  // @environment runtime ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: written by the profile's Ory identity provider.
  const publicUrl = process.env.ARCHIMANCY_ORY_KRATOS_PUBLIC_URL?.trim();
  // @environment runtime ARCHIMANCY_ORY_KRATOS_ADMIN_URL: written by the profile's Ory identity provider.
  const adminUrl = process.env.ARCHIMANCY_ORY_KRATOS_ADMIN_URL?.trim();
  // @environment runtime ARCHIMANCY_ORY_KRATOS_ISSUER: written by the profile's Ory identity provider.
  const issuer = process.env.ARCHIMANCY_ORY_KRATOS_ISSUER?.trim();
  if (!publicUrl || !adminUrl || !issuer) {
    throw new Error(
      'Agentic Starter Ory identity requires complete supervisor-provided public, admin, and issuer runtime bindings.',
    );
  }
  return { application, publicUrl, adminUrl, issuer };
}
