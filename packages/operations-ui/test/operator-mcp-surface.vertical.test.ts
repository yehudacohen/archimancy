import {
  app,
  applicationGraphFor,
  Database,
  postgres,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { type ApplicationGatewayNode, type ApplicationGraph, type ApplicationMcpServerNode, validateApplicationGraphStructure } from '@archimancy/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationMcpServers } from '../../compiler/src/application-mcp/emitter.js';
import { compileApplicationMcpPlacementRoutes } from '../../compiler/src/application-mcp/planner.js';
import { compileApplicationOperationCatalog } from '../../compiler/src/application-operations/index.js';
import { discoverApplicationGraphWithExports } from '../../compiler/src/pipeline/index.js';
import { createDeterministicApplicationAdmission } from '../../identity/src/index.js';
import { defineOperatorMcpSurface } from '../src/index.js';

const fixtureEntrypoint = new URL('./fixtures/operator-surface-app/app.ts', import.meta.url).pathname;

function neutralOperatorApplication(name: string) {
  const application = app(name);
  const records = pgTable('neutral_records', { id: text('id').primaryKey(), status: text('status').notNull() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'NeutralRecord', database });
  const listRecords = Record.view({
    input: type({}), output: type({ id: 'string' }).array(), database,
    authorize: ({ principal }) => principal.id.length > 0,
  }, async function listNeutralRecords() {
    return [];
  });
  return { application, Record, listRecords };
}

// A real application compiles the block: discovery, graph validation, MCP placement and the
// hosted (Kubernetes) MCP emitter. Before the block took command authorization and MCP resources, validation refused its gateway
// ("exposes commands without an application authorization callback") and the MCP emitter refused both servers
// ("requires a canonical resource and audience").
describe('defineOperatorMcpSurface in a compiled neutral application', () => {
  let graph: ApplicationGraph;
  beforeAll(async () => {
    const discovered = await discoverApplicationGraphWithExports(fixtureEntrypoint, 'composition', { profile: 'local', hosted: true });
    if (!discovered.ok) throw new Error(discovered.error.message);
    graph = discovered.value.graph;
  }, 300_000);

  const gateway = () => {
    const node = graph.nodes.find((candidate): candidate is ApplicationGatewayNode => candidate.id === 'gateway.admin-operations');
    if (!node) throw new Error('Expected gateway.admin-operations.');
    return node;
  };

  it('gives the owning gateway command authorization, so graph validation accepts its commands', () => {
    expect(gateway()).toMatchObject({ visibility: 'internal', materialization: 'generatedDeployment' });
    expect(gateway().commands).toHaveLength(2);
    expect(gateway().commandAuthorizationSource).toBe('({ principal }) => principal.roles?.includes("application-operator") === true');
    expect(validateApplicationGraphStructure(graph).filter(diagnostic => diagnostic.message.includes('gateway.admin-operations'))).toEqual([]);
  });

  it('declares both Admin MCP servers with their canonical resource as audience', () => {
    const servers = graph.nodes.filter((node): node is ApplicationMcpServerNode => node.kind === 'mcpServer')
      .sort((left, right) => right.name.localeCompare(left.name));
    expect(servers.map(({ name, resource, audience, access }) => ({ name, resource, audience, roles: access?.roles }))).toEqual([
      { name: 'admin-read', resource: 'https://operator.example.test/__archimancy/mcp/admin-read',
        audience: 'https://operator.example.test/__archimancy/mcp/admin-read', roles: ['application-observer', 'application-operator'] },
      { name: 'admin-mutate', resource: 'https://operator.example.test/__archimancy/mcp/admin-mutate',
        audience: 'https://operator.example.test/__archimancy/mcp/admin-mutate', roles: ['application-operator'] },
    ]);
  });

  it('routes both servers through the owning gateway and passes the hosted MCP emitter its OAuth resource check', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'neutral-operator-surface-'));
    try {
      const catalog = compileApplicationOperationCatalog(graph);
      const routes = compileApplicationMcpPlacementRoutes(graph, catalog);
      expect(routes.map(route => route.receiver.nodeId)).toEqual(Array(3).fill('gateway.admin-operations'));
      // The rest of hosted emission (Ory identity, database and runtime projections) belongs to a hosted profile;
      // the consumer's hosted build covers it. The block's part is the servers' canonical resource and audience.
      const hosted = await emitGeneratedApplicationMcpServers({
        graph, operationCatalog: catalog, outDir: join(outDir, 'mcp'), entrypoint: fixtureEntrypoint, executionTarget: 'kubernetes',
      }).then(() => 'emitted', (error: unknown) => String(error));
      expect(hosted).not.toMatch(/canonical resource and audience/u);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe('defineOperatorMcpSurface options', () => {
  it('passes an authored authorizeCommand to the owning gateway', () => {
    const { application, Record, listRecords } = neutralOperatorApplication('operator-authorization-option');
    const authorizeCommand = ({ principal }: { readonly principal: { readonly id: string } }) => principal.id === 'operator-on-call';
    defineOperatorMcpSurface(application, {
      reads: [listRecords],
      commands: [Record.update.requireApproval({ message: 'Changes one record.', expiresIn: '15m' })],
      authorizeCommand,
    });
    const node = applicationGraphFor(application.composition)?.nodes.find(candidate => candidate.id === 'gateway.admin-operations');
    expect(node?.kind === 'gateway' ? node.commandAuthorizationSource : undefined).toMatch(/principal\.id === ["']operator-on-call["']/u);
  });

  it('declares no command authorization for a read-only surface', () => {
    const { application, listRecords } = neutralOperatorApplication('operator-read-only');
    const surface = defineOperatorMcpSurface(application, { reads: [listRecords] });
    expect(surface.approvalGatedMcp).toBeUndefined();
    const node = applicationGraphFor(application.composition)?.nodes.find(candidate => candidate.id === 'gateway.admin-operations');
    expect(node?.kind === 'gateway' ? node.commandAuthorizationSource : 'missing').toBeUndefined();
  });

  it('refuses a workflow in an operator slot and names the request-command pattern', () => {
    const { application, listRecords } = neutralOperatorApplication('operator-workflow-slot');
    const Refresh = application.workflow('neutral.operator.slot.v1', {
      input: type({ id: 'string' }), output: type({ id: 'string' }),
    }, async input => ({ id: input.id }));
    const attempt = (selection: unknown, slot: 'reads' | 'commands') => () => defineOperatorMcpSurface(application, {
      // typecast: deliberately passes a workflow handle where the slot types exclude it, as an untyped caller can.
      reads: slot === 'reads' ? [selection as typeof listRecords] : [listRecords],
      ...(slot === 'commands' ? { commands: [selection as never] } : {}), // typecast: same deliberate workflow handle.
      requireApprovalOnCommands: false,
    });
    expect(attempt(Refresh, 'commands')).toThrow(/OPERATOR_MCP_SLOT_UNSUPPORTED: .*approval-gated model command that records the request/u);
    expect(attempt(Refresh, 'reads')).toThrow(/OPERATOR_MCP_SLOT_UNSUPPORTED: .*reads take queries and views/u);
  });
});

describe('@archimancy/operations-ui defineOperatorMcpSurface + console bridge', () => {
  it('exposes dual Admin MCP + signed-in operator console through one canonical gateway.admin-operations with zero ambiguous receivers', async () => {
    const scope = trustedContext('principalScope', { schema: type('string > 0') });
    const application = app('dual-admin-surface-test');
    const dbProvider = application.provide(
      TransactionalDatabase.named('main'),
      Database.postgres.local({
        access: postgres.rls({ context: scope, column: 'principalScope' }),
      }),
    );

    const PublicItem = model(
      'public_items',
      {
        id: field.uuid('id').defaultRandom().primaryKey(),
        principalScope: field.text('principal_scope').notNull(),
        title: field.text('title').notNull(),
        revision: field.text('revision').notNull().default(''),
      },
      () => [],
      { name: 'PublicItem', access: 'required', revision: 'revision' },
    );

    const Incident = model(
      'operator_incidents',
      {
        id: field.uuid('id').defaultRandom().primaryKey(),
        principalScope: field.text('principal_scope').notNull(),
        summary: field.text('summary').notNull(),
        status: field.text('status').notNull().default('open'),
        revision: field.text('revision').notNull().default(''),
      },
      () => [],
      { name: 'Incident', access: 'required', revision: 'revision' },
    );

    const database = application.database.bind('main', {
      provider: dbProvider,
      schema: { PublicItem, Incident },
    });

    const listPublicItems = PublicItem.view(
      {
        input: type({}),
        output: type({ id: 'string', title: 'string' }).array(),
        database,
        authorize: ({ principal }) => principal.id.length > 0,
      },
      async function listPublicItemsQuery() {
        return [];
      },
    );

    const inspectIncidents = Incident.view(
      {
        input: type({}),
        output: type({ id: 'string', summary: 'string' }).array(),
        database,
        authorize: ({ principal }) => principal.id.length > 0,
      },
      async function inspectIncidentsQuery() {
        return [];
      },
    );

    const resolveIncident = Incident.update.requireApproval({
      message: 'Operator incident resolution requires explicit approval.',
      expiresIn: '15m',
    });

    const testAuthenticate = async () => createDeterministicApplicationAdmission({
      mode: 'starter',
      application: 'ops-test',
      subject: 'operator-1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'rev-1',
      roles: ['application-operator'],
      trustedContext: { principalScope: 'scope-1' },
    });

    // Separate public browser gateway owns public operations only.
    application.gateway('public', {
      queries: [listPublicItems],
      commands: [PublicItem.create],
      authorizeCommand: () => true,
      deployment: {
        namespace: 'ops-test',
        authenticate: testAuthenticate,
        cursorSecret: { name: 'ops-cursors', key: 'key' },
      },
    });
    application.role('member').can(listPublicItems, PublicItem.create);

    // Non-approval-gated operator commands must be rejected fail-closed by default.
    expect(() => defineOperatorMcpSurface(application, {
      reads: [inspectIncidents],
      commands: [Incident.delete],
    })).toThrow(/OPERATOR_MCP_APPROVAL_REQUIRED/u);

    // Dual Admin MCP + operator console surface owns operator reads + approval-gated commands on gateway.admin-operations.
    const surface = defineOperatorMcpSurface(application, {
      reads: [inspectIncidents],
      commands: [resolveIncident],
      deployment: {
        namespace: 'ops-test',
        authenticate: testAuthenticate,
        cursorSecret: { name: 'ops-cursors', key: 'key' },
      },
    });

    expect(surface.gatewayId).toBe('gateway.admin-operations');
    expect(surface.readOnlyMcp).toBeDefined();
    expect(surface.approvalGatedMcp).toBeDefined();

    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    if (!graph) return;
    const catalog = compileApplicationOperationCatalog(graph);

    // Compiler placement planner resolves ALL dual Admin MCP tools cleanly to gateway.admin-operations with ZERO ambiguous receivers!
    const routes = compileApplicationMcpPlacementRoutes(graph, catalog);
    expect(routes).toHaveLength(2);
    for (const route of routes) {
      expect(route.receiver.nodeId).toBe('gateway.admin-operations');
    }

    // Signed-in browser operator console calls the exact same operations through the bridge without adding a duplicate gateway.
    const bridge = surface.bindConsoleBridge({
      receiver: {
        handle: (req) => Response.json({ routedPath: new URL(req.url).pathname }),
      },
      resolveSession: () => ({ id: 'operator-1', roles: ['application-operator'] }),
    });
    const consoleReadUrl = `http://127.0.0.1:3000/__archimancy/admin/v1/reads/${encodeURIComponent(surface.readOperationIds[0] ?? '')}`;
    const res = await bridge.handle(new Request(consoleReadUrl));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      routedPath: `/__archimancy/internal/v1/operations/reads/${encodeURIComponent(surface.readOperationIds[0] ?? '')}`,
    });
  });
});
