import { app, applicationGraphFor, applicationModelCommandBindingForOperation, config, Database, defineApplicationCapabilityImplementation, defineApplicationProviderRuntime, EventLog, IdentityProvider, secret, TransactionalDatabase } from '@archimancy/archimancy';
import { authenticatedPrincipalId } from '@archimancy/archimancy/drizzle';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const parents = pgTable('disposable_native_parents', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  principalId: text('principal_id').notNull().default(authenticatedPrincipalId),
  revision: text('revision').notNull(),
});
export const children = pgTable('disposable_native_children', {
  id: text('id').primaryKey(),
  parentId: text('parent_id').notNull(),
  label: text('label').notNull(),
  principalId: text('principal_id').notNull().default(authenticatedPrincipalId),
  revision: text('revision').notNull(),
});

export const application = app('disposable-native-generated');
async function selectedIdentityProvider(request: Request) {
  const subject = request.headers.get('x-selected-identity');
  if (!subject || subject === 'revoked') return undefined;
  return {
    kind: 'provider-identity-evidence' as const,
    principal: {
      id: subject,
      identity: { id: `selected:${subject}`, kind: 'human' as const, issuer: 'selected-test-provider', subject },
      kind: 'human' as const,
      authenticationMethod: 'selected-test-provider',
      audience: ['disposable-native-generated'],
    },
    trustedContext: { selectedProvider: true },
  };
}
const selectedIdentity = IdentityProvider.fromEvidence(selectedIdentityProvider);
// The authored graph retains one semantic identity contract so gateways can
// fail closed before a physical assembly profile is selected. Each profile
// below then replaces this authority with its exact public or private runtime
// implementation during deployment-graph lowering.
application.provide(IdentityProvider, selectedIdentity);
const requirement = TransactionalDatabase.named('records');
const implementation = Database.postgres.local();
const identityProviderAccepts = IdentityProvider.accepts;
if (!identityProviderAccepts) {
  throw new Error('IdentityProvider must expose its versioned runtime validator.');
}
const externalImplementation = Database.externalPostgres({
  name: 'disposable-native-external', namespace: 'application-system',
  host: config.env('QUALIFIED_POSTGRES_HOST'),
  port: config.env.integer('QUALIFIED_POSTGRES_PORT'),
  database: config.env('QUALIFIED_POSTGRES_DATABASE'),
  user: secret.env('QUALIFIED_POSTGRES_USER'),
  password: secret.env('QUALIFIED_POSTGRES_PASSWORD'),
});
const selectedPrivateIdentity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: {
    package: '@archimancy/archimancy',
    export: 'IdentityProvider.fromEvidence',
    version: '0.1.0',
  },
  configuration: { kind: 'selected-provider-evidence' },
  runtimeAdapter: '@archimancy/compiler',
  readiness: 'archimancy.identity.callback.readiness/v1alpha1',
  lifecycle: 'external',
  migration: 'archimancy.identity.callback.migration/v1alpha1',
  maturity: 'experimental',
  dependencies: [{
    slot: 'database',
    requirement: TransactionalDatabase,
    requiredGuarantees: ['transactions', 'strongReads'],
    operations: ['database.read', 'database.write'],
    input: externalImplementation,
    visibility: 'explicitly-provided',
  }],
  value: defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'selected-provider-evidence',
    validate: identityProviderAccepts,
    construct: async () => ({
      kind: 'identity-provider' as const,
      authenticationMode: 'provider-evidence' as const,
      authenticate: selectedIdentityProvider,
    }),
  }),
});
application.profile('local', profile => {
  profile.provide(requirement, implementation);
  profile.provide(EventLog, EventLog.jetStream({ name: 'disposable-native-events', namespace: 'application-system' }));
  profile.provide(IdentityProvider, selectedIdentity);
});
application.profile('external', profile => {
  profile.provide(requirement, externalImplementation);
  profile.provide(EventLog, EventLog.jetStream({ name: 'disposable-external-events', namespace: 'application-system' }));
  profile.provide(IdentityProvider, selectedPrivateIdentity);
});
const database = application.database.bind('records', {
  provider: application.inject(requirement), schema: { parents, children }, migrations: { path: './migrations' },
});
export const Parent = application.model(parents, { name: 'Parent', database });
export const Child = application.model(children, { name: 'Child', database });
export const ParentById = Parent.view({
  input: type({ id: 'string' }), output: Parent.schema.select.array(), database,
  authorize: () => true, budgets: { maxRows: 1 },
}, function parentById(input, context) {
  return context.select(Parent).where(parent => parent.id.eq(input.id)).orderBy(parent => parent.id.asc());
});
application.role('selected-reader')
  .can(Parent.create.all(), ParentById)
  .bootstrap({
    id: 'selected:selected-reader',
    kind: 'human',
    issuer: 'selected-test-provider',
    subject: 'selected-reader',
  }, {
    reason: 'Disposable selected-provider qualification principal.',
  });
application.gateway('records', {
  visibility: 'public', queries: [ParentById], commands: [Parent.create],
  authorizeCommand: ({ principal }) => principal.kind !== 'anonymous',
  deployment: { namespace: 'application-system', cursorSecret: { name: 'disposable-native-cursor', key: 'secret' } },
});

Parent.create.beforeCommit({ transaction: { models: [Parent, Child] }, history: true }, async (parent, input, context) => {
  if (input.label === 'reject') throw new Error('neutral rejection');
  const childId = context.id('child');
  await context.models.Child?.create({
    id: childId,
    spec: {
      id: childId, parentId: parent.identity,
      label: input.label === 'rollback' ? 'invalid' : input.label,
      revision: context.id('child-revision'),
    },
  });
});

export const graph = applicationGraphFor(application.composition);
export const plan = application.implementationPlan('local');
export const externalPlan = application.implementationPlan('external');
export const createParent = applicationModelCommandBindingForOperation(Parent.create);
