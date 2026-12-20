// Sign-in with Ory: Kratos holds accounts and browser sessions, Hydra is the OAuth authorization server.
import { createHash } from 'node:crypto';
import { type ApplicationOptionalIdentityResult, type ApplicationRequestAdmission, IdentityProvider } from '@archimancy/archimancy';
import { canonicalJsonV1String } from '@archimancy/core';
import { createOryKratosAccountRoutes, OryKratosIdentityAdapter } from '@archimancy/identity-ory';
import { identitySchema } from './identity-schema.js';

// The runtime sets these variables in the workloads that authenticate requests.
function kratos() {
  const env = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`Missing ${name}.`);
    return value;
  };
  return new OryKratosIdentityAdapter({
    publicUrl: env('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL'),
    adminUrl: env('ARCHIMANCY_ORY_KRATOS_ADMIN_URL'),
    issuer: env('ARCHIMANCY_ORY_KRATOS_ISSUER'),
  });
}

// Undefined for a missing, expired or inactive session; Archimancy answers 401.
async function authenticateSupportInboxRequest(request: Request): Promise<ApplicationRequestAdmission | undefined> {
  const trustedContext = {};
  const principal = await kratos().authenticate(request, {
    application: 'support-inbox',
    audience: ['support-inbox'],
    // Each gateway re-admits the principal under its current catalog and authority revisions.
    catalogRevision: 'support-inbox',
    authorityRevision: 'support-inbox',
    trustedContextDigest: createHash('sha256').update(canonicalJsonV1String(trustedContext)).digest('hex'),
  });
  return principal ? { principal, trustedContext } : undefined;
}

// For anonymous queries: no session cookie is a visitor; a bad or expired session is refused, never a visitor.
async function authenticateOptionalSupportInboxRequest(request: Request): Promise<ApplicationOptionalIdentityResult> {
  if (!/(?:^|;\s*)ory_kratos_session=/u.test(request.headers.get('cookie') ?? '')) return { state: 'absent' };
  const admission = await authenticateSupportInboxRequest(request);
  return admission ? { state: 'authenticated', admission } : { state: 'rejected' };
}

// The sign-in and registration pages people open at /account/login and /account/registration.
let accountRoutes: ReturnType<typeof createOryKratosAccountRoutes> | undefined;
function account() {
  accountRoutes ??= createOryKratosAccountRoutes({ kratos: kratos() });
  return accountRoutes;
}

export const oryIdentity = IdentityProvider.from(authenticateSupportInboxRequest, {
  authenticateOptional: authenticateOptionalSupportInboxRequest,
  infrastructure: {
    kind: 'ory',
    stack: 'identity',
    deletionPolicy: 'retain',
    spec: {
      name: 'support-inbox-identity',
      namespace: 'support-inbox',
      kratos: { identitySchema },
      hydra: {},
    },
  },
  // Archimancy passes the application's page paths in `context`.
  handle: async (request, context) => (await account()(request, context)) ?? new Response('Not Found', { status: 404 }),
  ready: async () => {
    await kratos().ready();
  },
});
