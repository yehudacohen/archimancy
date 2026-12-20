import { app, applicationGraphFor, Database, EventLog, postgres, trustedContext, TransactionalDatabase } from '@archimancy/archimancy';
import { canonicalJsonV1String, type ApplicationImplementationPlan, type JsonValue } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { compileApplicationImplementationContributions, compileApplicationImplementationExecutionRequirements,
  issueSelectedApplicationImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationImplementationGraphSelection } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationLocalPostgresContributor, type ApplicationLocalPostgresContributionBinding } from '../src/local-postgres-contributor.js';
import { localPostgresBootstrapScript } from '../src/local-postgres-bootstrap.js';

function fixture() {
  const application = app('neutral-separate-rls-databases');
  // Explicit compile-only transport declaration; this test acquires no connection or stream.
  application.provide(EventLog, { kind: 'nats-jetstream', name: 'neutral-events',
    namespace: 'neutral-events-system', servers: ['nats://127.0.0.1:24413'], provision: false });
  const Workspace = trustedContext('workspace', { schema: type('string') });
  const image = `postgres@sha256:${'a'.repeat(64)}`;
  const primary = Database.postgres.local({ context: 'selected-daemon', image,
    physical: { port: 24411, containerName: 'neutral-primary', volumeName: 'neutral-primary-data' } });
  const rights = Database.postgres.local({ context: 'selected-daemon', image,
    physical: { port: 24412, containerName: 'neutral-rights', volumeName: 'neutral-rights-data' },
    access: postgres.rls({ context: Workspace, column: 'tenantId', default: 'required' }) });
  const Primary = TransactionalDatabase.named('primary'), Rights = TransactionalDatabase.named('rights');
  const primaryBinding = application.provide(Primary, primary);
  application.model('PrimaryRecord', { spec: type({ id: 'string' }), database: primaryBinding });
  const rightsBinding = application.provide(Rights, rights);
  const records = pgTable('neutral_rights_records', { id: text('id').primaryKey(), tenantId: text('tenant_id').notNull() });
  const database = application.database.bind('rights', { provider: rightsBinding, schema: { records } });
  application.model(records, { name: 'ScopedRecord', database });
  application.profile('local', profile => { profile.provide(Primary, primary); profile.provide(Rights, rights); });
  const plan = application.implementationPlan('local');
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored graph');
  const graph = applicationImplementationGraphSelection(authored, plan).graph;
  const bindings: ApplicationLocalPostgresContributionBinding[] = plan.implementations.map(implementation => {
    const configuration = implementation.configuration;
    if (!object(configuration)) throw new Error('Missing provider configuration');
    const provider = configuration.access !== undefined ? rights : primary;
    if (!provider.physical) throw new Error('Missing physical declaration');
    return { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
      resources: { implementationId: implementation.id, ...provider.physical, context: 'selected-daemon', image,
        credentialFile: `/private/neutral/${provider.physical.containerName}/admin`,
        runtimeBootstrap: { credentialFile: `/private/neutral/${provider.physical.containerName}/runtime`,
          scriptFile: `/private/neutral/${provider.physical.containerName}/bootstrap` } },
      configuration: [], administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' } };
  });
  const contributor = applicationLocalPostgresContributor(bindings);
  const compiled = compileApplicationImplementationExecutionRequirements(plan, [contributor]);
  const selected = plan.bindings.map(binding => {
    const implementation = plan.implementations.find(candidate => candidate.id === binding.implementation);
    const node = graph.nodes.find(candidate => candidate.kind === 'provider'
      && candidate.config?.assemblyBinding && typeof candidate.config.assemblyBinding === 'object'
      && Reflect.get(candidate.config.assemblyBinding, 'bindingId') === binding.id);
    if (!node || !implementation) throw new Error('Missing genuine selected database binding');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const issue = (candidate = graph) => issueSelectedApplicationImplementationExecution({ graph: candidate, profile: 'local',
    selectedPlan: plan, requirements: compiled.artifact, requirementsDigest: compiled.digest, selected });
  const scoped = plan.implementations.find(candidate => object(candidate.configuration) && candidate.configuration.access !== undefined);
  if (!scoped || !object(scoped.configuration)) throw new Error('Missing selected rights policy');
  return { plan, graph, bindings, contributor, compiled, scoped, issue };
}

it('admits required access identity while preserving separate physical rights and generated RLS enforcement', () => {
  const f = fixture();
  const contributions = compileApplicationImplementationContributions(f.plan, [f.contributor]);
  expect(contributions).toHaveLength(2);
  expect(new Set(contributions.flatMap(entry => entry.contribution.physicalClaims?.map(claim => claim.identity))).size).toBe(4);
  expect(f.bindings.map(binding => binding.resources.volumeName).sort()).toEqual(['neutral-primary-data', 'neutral-rights-data']);
  expect(f.bindings.map(binding => binding.resources.runtimeBootstrap?.credentialFile).sort())
    .toEqual(['/private/neutral/neutral-primary/runtime', '/private/neutral/neutral-rights/runtime']);
  expect(f.scoped.configuration).toMatchObject({ access: { kind: 'postgresRls', default: 'required', column: 'tenantId',
    setting: 'archimancy.context.workspace', context: { name: 'workspace', source: 'identity-provider', trust: 'server-admitted' } } });
  expect(f.issue().selectedPlan).toBe(f.plan);
  const models = f.graph.nodes.filter(node => node.kind === 'model');
  const scopedModel = models.find(model => model.name === 'ScopedRecord');
  expect(scopedModel?.runtime?.nativeRelational?.access).toMatchObject({ context: 'workspace', column: 'tenant_id', setting: 'archimancy.context.workspace' });
  const sql = frameworkMigrationSql(models);
  expect(sql).toContain('ALTER TABLE "neutral_rights_records" ENABLE ROW LEVEL SECURITY;');
  expect(sql).toContain('ALTER TABLE "neutral_rights_records" FORCE ROW LEVEL SECURITY;');
  expect(sql).toContain(`USING ("tenant_id"::text = current_setting(''archimancy.context.workspace'', true)) WITH CHECK`);
  expect(localPostgresBootstrapScript('archimancy_runtime')).toContain('NOSUPERUSER NOBYPASSRLS');
});

it('refuses changed or removed selected access projection despite unchanged binding IDs', () => {
  const f = fixture();
  const node = f.graph.nodes.find(candidate => candidate.kind === 'provider' && candidate.config?.assemblyBinding
    && typeof candidate.config.assemblyBinding === 'object'
    && Reflect.get(candidate.config.assemblyBinding, 'implementationId') === f.scoped.id);
  if (node?.kind !== 'provider' || !node.config || !object(node.config.transactionalDatabase)) throw new Error('Missing selected PostgreSQL graph projection');
  const { access: omitted, ...withoutAccess } = node.config.transactionalDatabase;
  for (const transactionalDatabase of [withoutAccess, { ...node.config.transactionalDatabase, access: { default: 'global' } }]) {
    expect(() => f.issue({ ...f.graph, nodes: f.graph.nodes.map(candidate => candidate.id === node.id
      ? { ...node, config: { ...node.config, transactionalDatabase } } : candidate) })).toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  }
  void omitted;
});

it.each(['global', 'extra-field', 'foreign-context', 'caller-trust', 'schema-payload', 'bad-column'])
('refuses malformed %s serialized policy identity without echoing its values', kind => {
  const f = fixture();
  const configuration = f.scoped.configuration;
  if (!object(configuration)) throw new Error('Missing configuration');
  const access = configuration.access;
  if (!object(access)) throw new Error('Missing access');
  const context = access.context;
  if (!object(context)) throw new Error('Missing context');
  const replacement: JsonValue = kind === 'global' ? { ...access, default: 'global' }
    : kind === 'extra-field' ? { ...access, token: 'private-value' }
    : kind === 'foreign-context' ? { ...access, context: { ...context, kind: 'callerContext' } }
    : kind === 'caller-trust' ? { ...access, context: { ...context, trust: 'caller-admitted' } }
    : kind === 'schema-payload' ? { ...access, context: { ...context, schema: { type: 'string' } } }
    : { ...access, column: 'private-value;DROP' };
  const changed = { ...f.scoped, configuration: { ...configuration, access: replacement } };
  const digest = digestApplicationDeploymentValue(changed.configuration);
  const implementation = { ...changed, identity: { ...changed.identity, configurationDigest: digest } };
  const plan: ApplicationImplementationPlan = { ...f.plan, implementations: f.plan.implementations.map(candidate => candidate.id === changed.id ? implementation : candidate) };
  const bindings = f.bindings.map(binding => binding.implementationId === changed.id ? { ...binding, configurationDigest: digest } : binding);
  expect(() => compileApplicationImplementationContributions(plan, [applicationLocalPostgresContributor(bindings)]))
    .toThrow('LOCAL_POSTGRES_ACCESS_IDENTITY_INVALID');
  expect(canonicalJsonV1String(f.scoped.configuration)).not.toContain('private-value');
});

function object(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
