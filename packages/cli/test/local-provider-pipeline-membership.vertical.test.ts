// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Maintained local compilation must preserve provider-native migration artifacts
// and database membership. Provider execution and retained handoff are separate
// authority gates; this compilation regression performs neither.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { assertSelectedLocalProviderSet } from '../../compiler/src/application-processors/index.js';
import { compileTypeKroComposition } from '../../compiler/src/pipeline/index.js';
import { applicationImplementationGraphSelection } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { readLocalRuntimeArtifacts } from '../src/local-development-command.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

it('decodes database membership from the actual profile-selected pipeline manifest', async () => {
  const root = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-membership-pipeline-'));
  try {
    const entrypoint = join(root, 'application.ts');
    await mkdir(join(root, 'migrations'));
    await writeFile(join(root, 'migrations', '0000_records.sql'), 'create table records (id text primary key);\n');
    await writeFile(entrypoint, `
import { app, ApplicationHost, Database, EventLog, TransactionalDatabase, IdentityProvider } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('pipeline-membership', { namespace: 'pipeline-membership' });
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'pipeline-membership', subject: 'reader',
  audience: ['pipeline-membership'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
}));
const requirement = TransactionalDatabase.named('records');
const implementation = Database.postgres.local();
const provider = application.provide(requirement, implementation);
const PrimaryEvents = EventLog.named('primary');
const AuditEvents = EventLog.named('audit');
const primaryImplementation = EventLog.jetStream({ name: 'primary-events', stream: 'PRIMARY_EVENTS', subjectPrefix: 'primary' });
const auditImplementation = EventLog.jetStream({ name: 'audit-events', stream: 'AUDIT_EVENTS', subjectPrefix: 'audit', provision: false });
const primaryEvents = application.provide(PrimaryEvents, primaryImplementation);
application.provide(AuditEvents, auditImplementation);
application.defaults({ eventLog: primaryEvents });
const host = ApplicationHost.managed();
application.provide(EventLog, primaryImplementation);
application.provide(ApplicationHost, host);
application.profile('local', profile => {
  profile.provide(requirement, implementation);
  profile.provide(PrimaryEvents, primaryImplementation);
  profile.provide(AuditEvents, auditImplementation);
  profile.provide(EventLog, primaryImplementation);
  profile.provide(ApplicationHost, host);
});
const records = pgTable('records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider, schema: { records }, migrations: { path: './migrations' } });
const Record = application.model(records, { name: 'Record', database });
Record.create.beforeCommit({}, async function fixturePolicy() {});
application.http('reader').post('ready', '/ready', { internal: true,
  input: type({}), output: type({ ready: 'boolean' }),
}, async () => ({ ready: true })).public();
export const membershipStack = application.composition;
`);
    const outDir = join(root, 'output');
    const compiled = await compileTypeKroComposition({
      entrypoint, compositionName: 'membershipStack', outDir, profile: 'local', executionTarget: 'local',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false,
        allowFilesystemAccess: false, allowNetworkAccess: false, allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    if (!compiled.ok) throw new Error(compiled.error.message);
    expect(compiled.value.artifacts.migrationArtifacts).toHaveLength(1);
    const migration = compiled.value.artifacts.migrationArtifacts[0];
    if (!migration?.postgresMigration) throw new Error('Expected selected provider-native migration artifact.');
    expect(migration.container).toBeUndefined();
    expect(migration.resources).toEqual([]);
    expect(migration.postgresMigration.databaseAuthority.runtimeAdapter).toBe('@archimancy/runtime-postgres');
    expect(migration.postgresMigration.sources).toMatchObject([{ key: '0000_records.sql' }]);
    expect(await readFile(migration.sourcePath, 'utf8')).toContain('create table records (id text primary key);');
    const decoded = await readLocalRuntimeArtifacts(compiled.value.artifacts.manifestJsonPath, outDir);
    const http = decoded.filter(artifact => artifact.role === 'http');
    expect(http).toHaveLength(1);
    expect(http[0]?.databaseConsumerNodeIds).toEqual(['model.record']);
    expect(http[0]?.executionNodeIds).toContain('server.reader');
    expect(http[0]?.digest).toBe(compiled.value.artifacts.httpArtifacts[0]?.digest);
    const graphPath = compiled.value.artifacts.applicationGraphJsonPath;
    const plansPath = compiled.value.artifacts.implementationPlansJsonPath;
    if (!graphPath || !plansPath) throw new Error('Expected selected graph and implementation plan artifacts.');
    const graph = JSON.parse(await readFile(graphPath, 'utf8'));
    const planSet = JSON.parse(await readFile(plansPath, 'utf8'));
    const plan = planSet.plans.find((candidate: { profile: { id: string } }) => candidate.profile.id === 'local');
    const model = graph.nodes.find((node: { kind: string; runtime?: unknown }) => node.kind === 'model');
    const processor = graph.nodes.find((node: { kind: string }) => node.kind === 'processor');
    if (!plan || !model?.runtime || !processor || !('eventLog' in processor)) throw new Error('Expected concrete local provider graph.');
    const eventProviderNodeId = (processor as { eventLog?: { nodeId?: string } }).eventLog?.nodeId;
    if (!eventProviderNodeId) throw new Error('Expected processor EventLog authority.');
    const selected = applicationImplementationGraphSelection(graph, plan);
    const eventSelection = selected.bindings.find(binding => binding.providerNodeId === eventProviderNodeId);
    const auditSelection = selected.bindings.find(binding => binding.providerNodeId.includes('.audit'));
    const hostNode = graph.nodes.find((node: { kind: string; interface?: string }) => node.kind === 'provider' && node.interface === 'ApplicationHost');
    const hostSelection = selected.bindings.find(binding => binding.providerNodeId === hostNode?.id);
    const databaseSelection = selected.bindings.find(binding => binding.providerNodeId === model.runtime?.providerNodeId);
    if (!eventSelection || !auditSelection || !hostSelection || !databaseSelection) throw new Error('Incomplete selected provider set.');
    expect(migration.postgresMigration.databaseAuthority).toMatchObject({
      providerNodeId: model.runtime.providerNodeId,
      implementationId: databaseSelection.implementationId,
    });
    expect(graph.nodes.find((node: { id: string }) => node.id === eventProviderNodeId)?.implementation).toBe('nats-jetstream');
    expect(() => assertSelectedLocalProviderSet(graph, model.id, model.runtime, eventProviderNodeId, plan, processor.id)).not.toThrow();
    const externalEventPlan = { ...plan, bindings: plan.bindings.map((binding: { id: string; implementation: string }) => binding.id === eventSelection.bindingId ? { ...binding, implementation: auditSelection.implementationId } : binding) };
    // C1081's first/any scan would still see the stale graph's primary NATS
    // node and a valid jet-stream implementation; only the selected relation
    // rejects this admitted-but-wrong audit binding.
    expect(graph.nodes.find((node: { id: string }) => node.id === eventProviderNodeId)?.implementation).toBe('nats-jetstream');
    expect(externalEventPlan.implementations.some((implementation: { identity?: { provider?: { export?: string } } }) => implementation.identity?.provider?.export === 'EventLog.jetStream')).toBe(true);
    expect(() => assertSelectedLocalProviderSet(graph, model.id, model.runtime, eventProviderNodeId, externalEventPlan, processor.id)).toThrow(/admitted/);
    const unresolvedEventPlan = { ...plan, bindings: plan.bindings.map((binding: { id: string; implementation: string }) => binding.id === eventSelection.bindingId ? { ...binding, implementation: 'unresolved-event-log' } : binding) };
    expect(() => assertSelectedLocalProviderSet(graph, model.id, model.runtime, eventProviderNodeId, unresolvedEventPlan, processor.id)).toThrow(/missing implementation|admitted/);
    const wrongHostPlan = { ...plan, bindings: plan.bindings.map((binding: { id: string; implementation: string }) => binding.id === hostSelection.bindingId ? { ...binding, implementation: databaseSelection.implementationId } : binding) };
    expect(plan.implementations.some((implementation: { identity?: { provider?: { export?: string } } }) => implementation.identity?.provider?.export === 'ApplicationHost.managed')).toBe(true);
    expect(() => assertSelectedLocalProviderSet(graph, model.id, model.runtime, eventProviderNodeId, wrongHostPlan, processor.id)).toThrow(/admitted/);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);
