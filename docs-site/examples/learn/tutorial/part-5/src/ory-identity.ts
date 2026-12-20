// Real sign-in with Ory: Kratos holds accounts and sessions, Hydra issues the OAuth tokens agents present over MCP.
import { createHash, randomBytes } from 'node:crypto';
import { type ApplicationRequestAdmission, IdentityProvider } from '@archimancy/archimancy';
import { canonicalJsonV1String } from '@archimancy/core';
import { createOryHydraIdentityRoutes, createOryKratosAccountRoutes, OryHydraOAuthAdapter, OryKratosIdentityAdapter } from '@archimancy/identity-ory';
import { identitySchema } from './identity-schema';

// The runtime sets these variables in the workloads that authenticate requests.
function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}
function kratos() {
  return new OryKratosIdentityAdapter({
    publicUrl: env('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL'),
    adminUrl: env('ARCHIMANCY_ORY_KRATOS_ADMIN_URL'),
    issuer: env('ARCHIMANCY_ORY_KRATOS_ISSUER'),
  });
}

// Undefined for a missing, expired or inactive session; Archimancy answers 401.
async function authenticate(request: Request): Promise<ApplicationRequestAdmission | undefined> {
  const trustedContext = {};
  const principal = await kratos().authenticate(request, {
    application: 'my-app',
    audience: ['my-app'],
    catalogRevision: 'my-app',
    authorityRevision: 'my-app',
    trustedContextDigest: createHash('sha256').update(canonicalJsonV1String(trustedContext)).digest('hex'),
  });
  return principal ? { principal, trustedContext } : undefined;
}

// The sign-in and registration pages people open at /account/login and /account/registration.
let accountRoutes: ReturnType<typeof createOryKratosAccountRoutes> | undefined;
function account() {
  accountRoutes ??= createOryKratosAccountRoutes({ kratos: kratos() });
  return accountRoutes;
}

// Hydra's login and consent pages, served by the application. Built once per process.
let oauthRoutes: ReturnType<typeof createOryHydraIdentityRoutes> | undefined;
function oauth() {
  oauthRoutes ??= createOryHydraIdentityRoutes({
    kratosSessionIssuer: env('ARCHIMANCY_ORY_KRATOS_ISSUER'),
    hydra: new OryHydraOAuthAdapter({
      publicUrl: env('ARCHIMANCY_ORY_HYDRA_PUBLIC_URL'),
      adminUrl: env('ARCHIMANCY_ORY_HYDRA_ADMIN_URL'),
    }),
    session: async (request) => {
      try { return (await kratos().session(request)).identity.subject; } catch { return undefined; }
    },
    // Forms live for one process; a restart asks the person to consent again.
    bindingSecret: randomBytes(32).toString('base64url'),
    scopeDescriptions: { 'tickets:read': 'Read the support inbox', 'tickets:propose': 'Propose a team for a ticket' },
  });
  return oauthRoutes;
}

export const oryIdentity = IdentityProvider.from(authenticate, {
  infrastructure: {
    kind: 'ory',
    stack: 'identity',
    deletionPolicy: 'retain',
    spec: { name: 'my-app-identity', namespace: 'my-app-system', kratos: { identitySchema }, hydra: {} },
  },
  // Archimancy passes the application's page paths in `context`.
  handle: async (request, context) =>
    (await account()(request, context)) ?? (await oauth()(request)) ?? new Response('Not Found', { status: 404 }),
  ready: async () => {
    await kratos().ready();
  },
});
