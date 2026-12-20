// Ory as the identity provider: Kratos holds accounts, Hydra issues the OAuth tokens agents present over MCP.
import { createHash } from 'node:crypto';
import { type ApplicationRequestAdmission, IdentityProvider } from '@archimancy/archimancy';
import { canonicalJsonV1String } from '@archimancy/core';
import { OryKratosIdentityAdapter } from '@archimancy/identity-ory';

const identitySchema = JSON.stringify({
  $id: 'https://schemas.example.com/person.json',
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    traits: {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email', 'ory.sh/kratos': { credentials: { password: { identifier: true } } } },
      },
      required: ['email'],
      additionalProperties: false,
    },
  },
});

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

async function authenticate(request: Request): Promise<ApplicationRequestAdmission | undefined> {
  const trustedContext = {};
  const principal = await kratos().authenticate(request, {
    application: 'support-inbox',
    audience: ['support-inbox'],
    catalogRevision: 'support-inbox',
    authorityRevision: 'support-inbox',
    trustedContextDigest: createHash('sha256').update(canonicalJsonV1String(trustedContext)).digest('hex'),
  });
  return principal ? { principal, trustedContext } : undefined;
}

export const oryIdentity = IdentityProvider.from(authenticate, {
  infrastructure: {
    kind: 'ory',
    stack: 'identity',
    deletionPolicy: 'retain',
    spec: { name: 'support-inbox-identity', namespace: 'support-inbox', kratos: { identitySchema }, hydra: {} },
  },
  ready: async () => {
    await kratos().ready();
  },
});
