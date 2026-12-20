// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import {
  app,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
  IdentityProvider,
} from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('private-identity-profile-fixture', {
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});

const namespace = 'private-identity-profile-fixture-system';
const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'private-provider-evidence',
  credentials: {
    clientSecret: {
      secret: { apiVersion: 'v1', kind: 'Secret', name: 'private-identity', namespace },
      key: 'client-secret',
    },
  },
  validate: IdentityProvider.accepts!,
  construct: async runtime => ({
    kind: 'identity-provider' as const,
    authenticationMode: 'provider-evidence' as const,
    ready: async () => undefined,
    authenticateOptional: async (): Promise<{ state: 'absent' }> => ({ state: 'absent' }),
    authenticate: async () => ({
      kind: 'provider-identity-evidence' as const,
      principal: {
        id: `private-${runtime.credentials.clientSecret.length}`,
        kind: 'workload' as const,
        authenticationMethod: 'private-introspection',
        identity: {
          id: 'private-client',
          issuer: 'https://identity.example.test',
          subject: 'private-client',
          kind: 'workload' as const,
        },
        audience: ['private-identity-profile-fixture'],
      },
      trustedContext: { issuer: 'https://identity.example.test' },
    }),
  }),
});

const selectedIdentity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: {
    package: '@example/private-identity',
    export: 'privateIdentity',
    version: '1.0.0',
  },
  configuration: { kind: 'private-provider-evidence' },
  runtimeAdapter: '@example/private-identity/runtime',
  readiness: 'example.private-identity.readiness/v1',
  lifecycle: 'external',
  migration: 'example.private-identity.migration/v1',
  maturity: 'experimental',
  value: privateIdentity,
});

const providers = application.include(agenticProfilesWith({
  developerIdentity: () => selectedIdentity,
}));
const sessions = pgTable('private_identity_profile_sessions', {
  id: text('id').primaryKey(),
});
const Session = application.model(sessions, {
  name: 'PrivateIdentityProfileSession',
  database: providers.database,
});
const ReadSession = Session.query({
  input: type({ id: 'string' }), output: Session.schema.select.array(), database: providers.database,
  authorize: () => true, budgets: { maxRows: 1 },
}, function readIdentitySession(input, context) {
  return context.select(Session).where(session => session.id.eq(input.id)).orderBy(session => session.id.asc());
});
application.gateway('sessions', { queries: [ReadSession], deployment: {
  namespace, cursorSecret: { namespace, name: 'session-cursors', key: 'key' },
} });
application.gateway('explicit-authentication', { queries: [ReadSession], deployment: {
  namespace, cursorSecret: { namespace, name: 'session-cursors', key: 'key' },
  authenticate: async () => { throw new Error('Explicit gateway authentication rejected.'); },
} });
const http = application.http('private-identity', { namespace });
http.post('session', '/session', { internal: true,
  input: type({}),
  output: type({ ok: 'boolean' }),
}, async () => ({ ok: true })).public();

export const composition = application.composition;
