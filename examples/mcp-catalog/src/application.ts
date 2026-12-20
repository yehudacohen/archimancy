// A neutral catalog served to agents over MCP. Its public query is
// anonymous. Notes are private: an agent acts for a signed-in person through
// OAuth (Hydra as the authorization server, Kratos for login), and each tool
// requires its own scope. Archiving a list waits for that person's approval
// of the exact call, given on an approval page while signed in.
import { randomBytes } from 'node:crypto';
import {
  ApplicationHost,
  type ApplicationIdentityHttpContext,
  app,
  Database,
  EventLog,
  IdentityProvider,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { createOryApprovalRoutes, createOryHydraIdentityRoutes, createOryKratosAccountRoutes, OryHydraOAuthAdapter, OryKratosIdentityAdapter } from '@archimancy/identity-ory';
import { type } from 'arktype';
import { asc, eq } from 'drizzle-orm';
import { entries, lists, notes } from './schema.js';

const application = app('mcp-catalog', { namespace: 'mcp-catalog-system' });

const identitySchema = JSON.stringify({
  $id: 'https://schemas.mcp-catalog.test/person.json',
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    traits: {
      type: 'object',
      properties: {
        email: {
          type: 'string', format: 'email',
          'ory.sh/kratos': { credentials: { password: { identifier: true } } },
        },
      },
      required: ['email'],
      additionalProperties: false,
    },
  },
});

/**
 * Sign-in and registration pages, Hydra login, consent and connected-client
 * pages, and the call-approval pages, built once per process. Each reads the
 * browser's Kratos session; a browser without one is sent to the sign-in page.
 */
function identityRoutes() {
  const key = Symbol.for('mcp-catalog.identity-routes');
  const cached = Reflect.get(globalThis, key);
  // typecast: this process stored exactly these routes under its own symbol below.
  if (cached) return cached as { account: ReturnType<typeof createOryKratosAccountRoutes>; oauth: ReturnType<typeof createOryHydraIdentityRoutes>; approvals: ReturnType<typeof createOryApprovalRoutes> };
  const env = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`Missing ${name}.`);
    return value;
  };
  const kratos = new OryKratosIdentityAdapter({
    publicUrl: env('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL'),
    adminUrl: env('ARCHIMANCY_ORY_KRATOS_ADMIN_URL'),
    issuer: env('ARCHIMANCY_ORY_KRATOS_ISSUER'),
  });
  const session = async (request: Request) => {
    try { return (await kratos.session(request)).identity.subject; } catch { return undefined; }
  };
  const oauth = createOryHydraIdentityRoutes({
    kratosSessionIssuer: env('ARCHIMANCY_ORY_KRATOS_ISSUER'),
    hydra: new OryHydraOAuthAdapter({
      publicUrl: env('ARCHIMANCY_ORY_HYDRA_PUBLIC_URL'),
      adminUrl: env('ARCHIMANCY_ORY_HYDRA_ADMIN_URL'),
    }),
    session,
    // Forms live for one process; a restart asks the person to consent again.
    bindingSecret: randomBytes(32).toString('base64url'),
    // The MCP endpoints this application serves; consent grants a requested one as the token audience.
    resources: (process.env.ARCHIMANCY_ORY_HYDRA_RESOURCES ?? '').split(',').filter(Boolean),
    scopeDescriptions: { 'notes:read': 'Read your notes', 'notes:write': 'Add notes for you', 'lists:write': 'Create and archive your lists' },
  });
  const approvals = createOryApprovalRoutes({ session, bindingSecret: randomBytes(32).toString('base64url') });
  const routes = { account: createOryKratosAccountRoutes({ kratos }), oauth, approvals };
  Reflect.set(globalThis, key, routes);
  return routes;
}

const identity = IdentityProvider.from(async () => undefined, {
  authenticateOptional: async (request: Request) =>
    request.headers.has('authorization') ? { state: 'rejected' as const } : { state: 'absent' as const },
  infrastructure: {
    kind: 'ory',
    stack: 'identity',
    deletionPolicy: 'delete',
    spec: { name: 'mcp-catalog-identity', namespace: 'mcp-catalog-system', kratos: { identitySchema }, hydra: {} },
  },
  // The framework passes `approvals` where the approval gate runs.
  handle: async (request: Request, context?: ApplicationIdentityHttpContext) =>
    (await identityRoutes().account(request, context))
      ?? (await identityRoutes().oauth(request))
      ?? (await identityRoutes().approvals(request, context?.approvals, context))
      ?? new Response('Not Found', { status: 404 }),
  ready: async () => undefined,
});
const postgres = Database.postgres.local({
  context: 'orbstack',
  image: 'docker.io/library/postgres@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32',
  physical: { port: 26911, containerName: 'archimancy-mcp-catalog-postgres', volumeName: 'archimancy-mcp-catalog-data' },
});
const provider = application.provide(TransactionalDatabase, postgres);
application.provide(IdentityProvider, identity);
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, postgres);
  profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, EventLog.jetStream({ name: 'mcp-catalog-events', namespace: 'mcp-catalog-system', storageSize: '1Gi' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'mcp-catalog-host' }));
});

const database = application.database.bind('catalog', {
  provider,
  schema: { entries, lists, notes },
  migrations: { path: '../migrations' },
});
const Entry = application.model(entries, { name: 'Entry', database });
export const Note = application.model(notes, { name: 'Note', database });
Note.create.applicationPolicy();
export const List = application.model(lists, { name: 'List', database });
List.create.applicationPolicy();
// Archiving changes what agents may do with the list, so each call waits for the owner's approval.
List.update.requireApproval({ expiresIn: '1m', message: 'Archive this list? Agents can no longer add to it.', preview: ['identity', 'patch'] });
application.role('application-operator').can(List.update.all());

export const EntriesByTopic = Entry.view({
  input: type({ topic: 'string' }),
  output: Entry.schema.select.array(),
  database,
  authorize: () => true,
  budgets: { maxRows: 50 },
}, function entriesByTopic(input, context) {
  return context.select(Entry).where((entry) => entry.topic.eq(input.topic)).orderBy((entry) => entry.id.asc());
});
EntriesByTopic.public({ anonymous: true });

/** The signed-in person's own notes; another person's notes never match. */
export const MyNotes = Note.view({
  input: type({}),
  output: Note.schema.select.array(),
  database,
  authorize: ({ principal }) => Boolean(principal?.id),
  budgets: { maxRows: 50 },
}, async function myNotes(_input, context) {
  // Portable context.select captures are pure and cannot read the principal; the bound database can.
  return database.select().from(notes).where(eq(notes.ownerId, context.principal.id)).orderBy(asc(notes.id)).limit(50);
});

application.gateway('public', {
  queries: [EntriesByTopic],
  visibility: 'public',
  deployment: {
    namespace: 'mcp-catalog-system',
    cursorSecret: { name: 'mcp-catalog-cursors', key: 'key' },
  },
});

// The signed-in operations' generated receiver; MCP tools invoke them through it.
application.gateway('notes', {
  queries: [MyNotes],
  commands: [Note.create, List.create, List.update],
  // Only a signed-in person adds notes; the model policy still applies.
  authorizeCommand: ({ principal }) => Boolean(principal.id),
  deployment: {
    namespace: 'mcp-catalog-system',
    cursorSecret: { name: 'mcp-catalog-notes-cursors', key: 'key' },
  },
});

export const catalogMcp = application.mcp('catalog', {
  title: 'Neutral catalog',
  description: 'Browse catalog entries and keep private notes.',
  tools: [{
    name: 'entries_by_topic',
    operation: EntriesByTopic,
    title: 'Entries by topic',
    description: 'Lists catalog entries for one topic, ordered by id.',
  }, {
    name: 'add_note',
    operation: Note.create,
    title: 'Add a note',
    description: 'Adds a private note for the signed-in person.',
    scopes: ['notes:write'],
  }, {
    name: 'my_notes',
    operation: MyNotes,
    title: 'My notes',
    description: "Lists the signed-in person's notes.",
    scopes: ['notes:read'],
  }, {
    name: 'create_list',
    operation: List.create,
    title: 'Create a list',
    description: 'Creates a list for the signed-in person.',
    scopes: ['lists:write'],
  }],
});

application.mcp('operator', {
  title: 'Catalog operator',
  access: {
    roles: ['application-operator'], maximumTokenLifetimeSeconds: 600,
    withoutOAuth: 'omit', localBrowser: {},
  },
  tools: [{
    name: 'archive_list',
    operation: List.update,
    title: 'Archive a list',
    description: 'Archives a list with the signed-in operator’s approval.',
    scopes: ['lists:write'],
  }],
});

export const composition = application.composition;
