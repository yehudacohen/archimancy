// Neutral fixture: the application module that holds the handlers' helper. Every generated worker imports it
// through that helper, so each runtime bundle evaluates this module's registrations: a provider runtime that only
// an unselected profile provides and a model hook, whose callbacks close over a module helper and none of which
// that worker runs.
import { app, ApplicationHost, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, EventLog, IdentityProvider, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway,
  type ApplicationAssemblyProfileBuilder } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-compiled-runtime-workers', { namespace: 'neutral-compiled-system' });

/** The handlers' helper. */
export function label(value: string): string { return `neutral:${value}`; }

function salute(prefix: string): (value: string) => string { return value => `${prefix}:${value}`; }
interface Greeter { readonly kind: 'neutral-greeter'; readonly greet: (value: string) => string }
const isGreeter = (value: unknown): value is Greeter => Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'neutral-greeter');
const NeutralGreeter = defineApplicationProvider<Greeter>({ interface: 'NeutralGreeter', version: 'v1', accepts: isGreeter });
// Only a profile this compile does not select provides it, as in an application with several variants.
const unselectedGreeter = defineApplicationCapabilityImplementation(NeutralGreeter, {
  provider: { package: '@neutral/greeter', export: 'greeter', version: '1.0.0' }, configuration: { kind: 'neutral-greeter' },
  runtimeAdapter: '@neutral/greeter/runtime', readiness: 'neutral.greeter.ready.v1', lifecycle: 'external',
  migration: 'neutral.greeter.migration.v1', evidence: ['neutral.greeter.conformance'], maturity: 'beta',
  value: defineApplicationProviderRuntime(NeutralGreeter, { implementation: 'neutral-greeter', validate: isGreeter,
    construct: () => ({ kind: 'neutral-greeter' as const, greet: salute('greeter') }) }),
});

const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25448, containerName: 'neutral-compiled-runtime-db', volumeName: 'neutral-compiled-runtime-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const engine = WorkflowEngine.hatchet({ name: 'neutral-compiled-engine', namespace: 'neutral-compiled-system', provision: true, mode: 'stack' });
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, Scheduler.hatchet());
const events = EventLog.jetStream({ name: 'neutral-compiled-events', namespace: 'neutral-compiled-system', storageSize: '1Gi' });
application.provide(EventLog, events);
const environment = (profile: ApplicationAssemblyProfileBuilder) => {
  profile.provide(TransactionalDatabase, primary); profile.provide(WorkflowEngine, engine);
  profile.provide(Scheduler, Scheduler.hatchet()); profile.provide(EventLog, events);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-compiled-web' }));
};
application.profile('local', environment);
application.profile('unselected', profile => { environment(profile); profile.provide(NeutralGreeter, unselectedGreeter); });

export const notes = pgTable('compiled_notes', { id: text('id').primaryKey(), body: text('body').notNull() });
const audits = pgTable('compiled_audits', { id: text('id').primaryKey() });
export const database = application.database.bind('notes', { provider, schema: { notes, audits }, migrations: { path: './migrations' } });
const Audit = application.model(audits, { name: 'CompiledAudit', database });
Audit.create.beforeCommit({}, async function auditLabelled(audit) {
  if (!salute('audit')(audit.value.id)) throw new Error('neutral-compiled-empty');
});
