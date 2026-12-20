// Anonymous intake commands (0aj): an append-only model create declared `.public({ anonymous: true })`.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type ApplicationGraph, type ApplicationOperationCatalog, validateApplicationOperationCatalog } from '@archimancy/core';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { applicationAnonymousIntakeCommands } from '../src/application-anonymous-intake.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/anonymous-intake/app.ts', import.meta.url).pathname;
const createOperationId = 'archimancy://models/IntakeRequest/operations/create';

describe('anonymous intake commands', () => {
  let graph: ApplicationGraph;
  let plan: NonNullable<Awaited<ReturnType<typeof discoverApplicationGraphWithExports>> extends infer T ? T extends { ok: true; value: { selectedImplementationPlan?: infer P } } ? P : never : never>;
  let catalog: ApplicationOperationCatalog;

  beforeAll(async () => {
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    graph = discovered.value.graph;
    if (!discovered.value.selectedImplementationPlan) throw new Error('The local profile selected no implementation plan.');
    plan = discovered.value.selectedImplementationPlan;
    catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
  }, 120_000);

  it('classifies the create as a public anonymous intake that reads only what an anonymous query reads', () => {
    expect(catalog.operations.find(operation => operation.id === createOperationId)).toMatchObject({
      kind: 'model.create', authority: { classification: 'public', anonymousAccess: true },
    });
    const [intake, ...others] = applicationAnonymousIntakeCommands(graph, catalog);
    expect(others).toEqual([]);
    // The setting is served to signed-out visitors, so the intake may read it; the journal is private, so create-only.
    expect(intake?.readable).toEqual(['IntakeSetting']);
  });

  it('refuses an update, a delete or a custom operation declared anonymous when the graph is captured', () => {
    const application = app('neutral-anonymous-update');
    const provider = application.provide(TransactionalDatabase, Database.postgres.local({ context: 'inert-daemon' }));
    const rows = pgTable('neutral_rows', { id: text('id').primaryKey() });
    const Row = application.model(rows, { name: 'NeutralRow', database: application.database.bind('rows', { provider, schema: { rows } }) });
    expect(() => Row.update.public({ anonymous: true })).toThrow('append-only model create commands');
    expect(() => Row.delete.public({ anonymous: true })).toThrow('append-only model create commands');
  });

  it('refuses at compile time an anonymous update, an MCP tool, a missing key and a read of its own model', () => {
    // An update a hand-built graph or catalog marks anonymous never reaches a runtime.
    const anonymousUpdate: ApplicationOperationCatalog = { ...catalog, operations: catalog.operations.map(operation => operation.id === createOperationId
      ? { ...operation, kind: 'model.update' as const } : operation) };
    expect(() => applicationAnonymousIntakeCommands(graph, anonymousUpdate)).toThrow('APPLICATION_ANONYMOUS_INTAKE_NOT_APPEND_ONLY');
    expect(validateApplicationOperationCatalog(anonymousUpdate, { requireClassified: false }).map(diagnostic => diagnostic.message))
      .toContain('Anonymous access requires an explicitly public query or an append-only model create.');
    const mcp: ApplicationOperationCatalog = { ...catalog, operations: catalog.operations.map(operation => operation.id === createOperationId
      ? { ...operation, transports: [...operation.transports, { id: 'mcp.neutral.intake', transport: 'mcp', server: 'neutral' }] } : operation) };
    expect(() => applicationAnonymousIntakeCommands(graph, mcp)).toThrow('APPLICATION_ANONYMOUS_INTAKE_MCP_UNSUPPORTED');
    const keyless: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'model' && node.name === 'IntakeRequest' && node.common
      ? { ...node, common: { ...node.common, identity: { fields: ['id', 'settingId'], encoding: 'canonical-tuple-v1' as const } } } : node) };
    expect(() => applicationAnonymousIntakeCommands(keyless, catalog)).toThrow('APPLICATION_ANONYMOUS_INTAKE_KEY_REQUIRED');
    const selfRead: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'commandHandler' && node.id === catalog.operations
      .find(operation => operation.id === createOperationId)?.placement.nodeId
      ? { ...node, transaction: { ...node.transaction, selfRead: true } } : node) };
    expect(() => applicationAnonymousIntakeCommands(selfRead, catalog)).toThrow('APPLICATION_ANONYMOUS_INTAKE_PRIVATE_READ');
  });

  it('emits the anonymous gateway admission, the client address edge and the append-only kernel restriction', async () => {
    const output = await mkdtemp(join(tmpdir(), 'archimancy-anonymous-intake-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: output, executionTarget: 'local' });
      const gateway = artifacts.find(candidate => candidate.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected the generated gateway.');
      const source = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
      expect(source).toContain(`operationId: ${JSON.stringify(createOperationId)}`);
      expect(source.match(/, anonymous: true \}/g)).toHaveLength(1);
      expect(source).toContain('operationAuthority.authorizeAnonymousIntake(');
      expect(source).toContain('operationAuthority.admitAnonymousIntake(');
      expect(source).toContain(`filter(([key]) => key !== "x-archimancy-client-address")`);
      const processors = await emitGeneratedApplicationProcessors({ graph, entrypoint, outDir: join(output, 'processors'), executionTarget: 'local', implementationPlan: plan });
      const sources = await Promise.all(processors.map(processor => readFile(join(dirname(processor.sourcePath), 'processor.generated.ts'), 'utf8')));
      expect(sources.filter(text => text.includes('appendOnly: {"readable":["IntakeSetting"]}'))).toHaveLength(1);
      // The intake runs in its own processor group: its role writes only its own model, appends to the journal and only reads the setting.
      const emitted = processors[sources.findIndex(text => text.includes('appendOnly: {"readable":["IntakeSetting"]}'))];
      const intakeProcessor = graph.nodes.find(node => node.kind === 'processor' && node.handlers.some(handler => handler.nodeId === catalog.operations
        .find(operation => operation.id === createOperationId)?.placement.nodeId));
      expect(emitted?.databaseConsumerNodeIds?.length).toBeGreaterThan(0);
      // typecast: the access inference reads only an artifact's role, node identities and database consumers.
      const artifact = { name: 'intake', nodeId: intakeProcessor?.id, role: 'processor', source: 'processor.mjs', digest: `sha256:${'0'.repeat(64)}`,
        executionNodeIds: [], databaseConsumerNodeIds: emitted?.databaseConsumerNodeIds } as unknown as ApplicationRuntimeArtifact;
      const [connection] = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [artifact] });
      const tables = Object.fromEntries((connection?.tables ?? []).map(table => [table.table, table.access]));
      expect(tables).toMatchObject({ intake_requests: 'write', intake_journal: 'append', intake_settings: 'read' });
      expect(tables.intake_private_records).toBeUndefined();
    } finally { await rm(output, { recursive: true, force: true }); }
  }, 120_000);
});
