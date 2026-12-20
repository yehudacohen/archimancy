import { AI } from '@archimancy/ai';
import { app, applicationGraphFor, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { applicationImplementationConfigurationValues, applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { applicationGraphForComposition, applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { composition as agenticComposition } from './fixtures/approval-gated-mcp-agentic/application.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';

function neutralApplication() {
  const application = app('approval-policy', { namespace: 'approval-policy' });
  application.provide(IdentityProvider, IdentityProvider.from(async () => { throw new Error('authentication-required'); }));
  const records = pgTable('approval_records', { id: text('id').primaryKey(), label: text('label').notNull() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const read = application.query('records.list.v1', {
    input: type({}), output: type({ ok: 'boolean' }), database, reads: [Record],
    authorize: () => true, run: async () => ({ ok: true }),
  });
  return { application, Record, read };
}

it('carries an operation approval policy from authoring into the operation catalog', async () => {
  const { application, Record } = neutralApplication();
  const policy = {
    expiresIn: '15m', message: 'Remove this record?', preview: ['identity'],
    standing: { 'fixture-record': { identity: 'fixture-record' } },
  };
  Record.delete.applicationPolicy().requireApproval(policy);
  application.gateway('records', {
    commands: [Record.create, Record.delete],
    authorizeCommand: ({ principal }) => Boolean(principal.id),
    deployment: { namespace: 'approval-policy', cursorSecret: { name: 'records-cursor', key: 'key' } },
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected an authored graph.');
  const catalog = compileApplicationOperationCatalog(graph);
  const removal = catalog.operations.find((operation) => operation.kind === 'model.delete');
  expect(removal?.authority.approval).toEqual(policy);
  const creation = catalog.operations.find((operation) => operation.kind === 'model.create');
  expect(creation?.authority.approval).toBeUndefined();
  // The public command route refuses the gated operation; only the approval-enforcing route may run it.
  const outDir = await mkdtemp(join(tmpdir(), 'neutral-approval-policy-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Expected a generated gateway.');
    const generated = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(generated).toContain(`if (${JSON.stringify([removal?.id])}.includes(command.operationId))`);
    expect(generated).toContain('AUTHORIZATION_TRANSPORT_DENIED');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

it('refuses a per-call approval on an operation an in-application agent calls as a tool', () => {
  const { application, Record } = neutralApplication();
  application.provide(AI, AI.deterministic({ fixture: { response: 'ok' } }));
  Record.delete.applicationPolicy().requireApproval({ expiresIn: '15m', message: 'Remove this record?' });
  const identity = application.serviceIdentity('cleaner');
  identity.can(Record.delete);
  application.agent('cleaner', {
    identity, model: AI.model('cleaner', { capabilities: [AI.chat, AI.tools] }),
    instructions: 'Remove stale records.', tools: [Record.delete],
  }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected an authored graph.');
  // An agent's tool call runs as the agent's service identity: no person is invoking it, so nobody could
  // approve that exact call. Compiling it would silently drop the approval, so the compile refuses it.
  expect(() => compileApplicationOperationCatalog(graph)).toThrow(
    /APPLICATION_AGENT_TOOL_APPROVAL_UNSUPPORTED: agent cleaner tool archimancy:\/\/models\/Record\/operations\/delete requires approval\.\n {2}why: An agent calls its tools as its own service identity/u,
  );
});

/** The graph selected by one profile, as the compiler sees it: the identity provider runs its captured callbacks. */
function selectedProfileGraph(composition: Parameters<typeof applicationGraphForComposition>[0], profile = 'local',
  configuration: (reference: string) => string | undefined = () => undefined) {
  const graph = applicationGraphForComposition(composition);
  const plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find((value) => value.profile.id === profile);
  if (!graph || !plans || !plan) throw new Error(`Expected a ${profile} plan.`);
  captureDiscoveredApplicationProfileAuthority(graph);
  const selected = applicationImplementationGraphSelection(graph, plan, {
    configuration: applicationImplementationConfigurationValues(plan, configuration), materializeRuntimeConnections: true,
  });
  inheritSelectedApplicationAssemblyProfileAuthority(graph, selected.graph, plan.profile.id, plans.plans.map((value) => value.profile.id),
    selected.bindings.map((binding) => {
      const member = plan.implementations.find((value) => value.id === binding.implementationId);
      if (!member) throw new Error('Expected the selected member.');
      return { providerNodeId: binding.providerNodeId, bindingId: binding.bindingId, implementationId: binding.implementationId,
        profileDigest: plan.profile.digest, configurationDigest: member.identity.configurationDigest };
    }), plan);
  return selected.graph;
}

async function emittedGateway(composition: Parameters<typeof applicationGraphForComposition>[0], entrypoint: string,
  profile = 'local', configuration?: (reference: string) => string | undefined): Promise<{ source: string; files: readonly string[]; identityHttp?: string }> {
  const outDir = await mkdtemp(join(tmpdir(), 'neutral-approval-gate-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: selectedProfileGraph(composition, profile, configuration), outDir, entrypoint,
      ...(profile === 'local' ? { executionTarget: 'local' as const } : {}) });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Expected a generated gateway.');
    const files = await readdir(dirname(gateway.sourcePath));
    return { source: await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8'), files,
      ...(files.includes('identity-http.generated.ts') ? { identityHttp: await readFile(join(dirname(gateway.sourcePath), 'identity-http.generated.ts'), 'utf8') } : {}) };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

async function generatedGatewaySource(approval: boolean, pages = true): Promise<string> {
  return (await generatedGateway(approval, IdentityProvider.from(async () => undefined, {
    ...(pages ? { handle: async () => new Response('Not Found', { status: 404 }) } : {}),
    ready: async () => undefined,
  }))).source;
}

async function generatedGateway(approval: boolean, identity: ReturnType<typeof IdentityProvider.deterministic> | ReturnType<typeof IdentityProvider.from>,
  approvalsPath?: string) {
  const application = app('approval-gate', { namespace: 'approval-gate', ...(approvalsPath ? { publicRoutes: { approvalsPath } } : {}) });
  const postgres = Database.postgres.local({
    context: 'inert',
    image: 'docker.io/library/postgres@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32',
    physical: { port: 26999, containerName: 'inert-approval-postgres', volumeName: 'inert-approval-data' },
  });
  const provider = application.provide(TransactionalDatabase, postgres);
  application.provide(IdentityProvider, identity);
  application.profile('local', (profile) => {
    profile.provide(TransactionalDatabase, postgres);
    profile.provide(IdentityProvider, identity);
    profile.provide(EventLog, EventLog.jetStream({ name: 'inert-events', namespace: 'approval-gate', storageSize: '1Gi' }));
  });
  const records = pgTable('approval_records', { id: text('id').primaryKey(), label: text('label').notNull() });
  const database = application.database.bind('records', { provider, schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const removal = Record.delete.applicationPolicy();
  if (approval) removal.requireApproval({ expiresIn: '15m', message: 'Remove this record?' });
  application.gateway('records', {
    commands: [Record.delete],
    authorizeCommand: ({ principal }) => Boolean(principal.id),
    deployment: { namespace: 'approval-gate', cursorSecret: { name: 'records-cursor', key: 'key' } },
  });
  application.mcp('records', { tools: [{ name: 'remove_record', operation: Record.delete, description: 'Removes one record.' }] });
  return emittedGateway(application.composition, import.meta.filename);
}

it('runs an approval-gated operation received from MCP only where its approval pages can be served', async () => {
  // This identity provider has no HTTP protocol on the selected graph, so the gateway could create
  // reviews nobody can open: the compile is refused, naming the profile and the fix.
  await expect(generatedGatewaySource(true, false)).rejects.toThrow(
    /IdentityProvider selected by profile local has no HTTP surface to serve approval pages\. Select for profile local an IdentityProvider that serves HTTP/u);
  // With a captured HTTP protocol, the gateway serves its approval pages through it.
  const gated = await generatedGatewaySource(true);
  expect(gated).toContain("import { callback as identityHttp } from './identity-http.generated.js';");
  expect(gated).toContain('const identity = Object.freeze({ handle: identityHttp });');
  // Control: the same operation without a policy gets no gate and no approval pages.
  const ungated = await generatedGatewaySource(false);
  expect(ungated).toContain('createApplicationInternalOperationHandler({');
  expect(ungated).not.toContain('approvalGate');
  expect(ungated).not.toContain('handleApprovalPage');
});

it('lets the developer approve on Local when the profile selects a deterministic identity', async () => {
  // Every request is the deterministic principal, so the framework's approval pages serve it without sign-in.
  const { source, identityHttp } = await generatedGateway(true, IdentityProvider.deterministic({
    mode: 'starter', application: 'approval-gate', subject: 'developer-1', audience: ['approval-gate'],
    catalogRevision: 'local-dev', authorityRevision: 'local-dev', roles: ['operator'],
  }));
  expect(source).toContain('const approvalPage = await handleApprovalPage(request);');
  // The page a person opens is a public path, never a framework one.
  expect(source).toContain('approvalsBaseUrl: "/approvals"');
  expect(source).not.toContain('__archimancy/v1/approvals');
  if (!identityHttp) throw new Error('Expected the identity HTTP callback.');
  const root = await mkdtemp(join(tmpdir(), 'neutral-deterministic-approvals-'));
  try {
    await writeFile(join(root, 'identity-http.mjs'), identityHttp.replace(/^import .*$/gmu, ''));
    // static-import-exception: the module under test is the identity HTTP callback the compiler just emitted.
    const { callback } = await import(join(root, 'identity-http.mjs'));
    const decisions: unknown[] = [];
    const review = { id: 'review-1', status: 'pending', operationName: 'Remove record', message: 'Remove this record?', expiresAt: '2099-01-01T00:00:00.000Z' };
    const approvals = {
      review: async (id: string, subject: string) => (id === 'review-1' && subject === 'developer-1' ? review : 'other-user'),
      decide: async (input: unknown) => { decisions.push(input); return { outcome: 'decided', review: { ...review, status: 'approved' } }; },
    };
    const context = { approvals, approvalBindingSecret: 'neutral-binding-secret-of-at-least-32-characters' };
    const page = await callback(new Request('http://127.0.0.1:3000/approvals/review-1'), context);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Remove this record?');
    const csrf = /name="csrf_token" value="([^"]+)"/u.exec(html)?.[1];
    const decided = await callback(new Request('http://127.0.0.1:3000/approvals/review-1', {
      method: 'POST', headers: { origin: 'http://127.0.0.1:3000' }, body: new URLSearchParams({ csrf_token: csrf ?? '', decision: 'approve' }),
    }), context);
    expect(decided.status).toBe(303);
    expect(decisions).toEqual([{ id: 'review-1', subject: 'developer-1', decision: 'approved' }]);
    expect((await callback(new Request('http://127.0.0.1:3000/__archimancy/v1/identity/other'), undefined)).status).toBe(404);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

it('serves approval pages at the application\'s own public path', async () => {
  const developer = IdentityProvider.deterministic({ mode: 'starter', application: 'approval-gate', subject: 'developer-1',
    audience: ['approval-gate'], catalogRevision: 'local-dev', authorityRevision: 'local-dev' });
  const { source } = await generatedGateway(true, developer, '/reviews');
  expect(source).toContain('approvalsBaseUrl: "/reviews"');
  expect(source).toContain('startsWith("/reviews/")');
  expect(source).toContain('approvalsPath: "/reviews"');
  expect(() => app('approval-branded', { publicRoutes: { approvalsPath: '/__archimancy/approvals' } })).toThrow('publicRoutes.approvalsPath');
}, 240_000);

it('serves the approval pages of an MCP-reached approval-gated command on the Starter and Developer agentic profiles', async () => {
  const fixture = new URL('./fixtures/approval-gated-mcp-agentic/application.ts', import.meta.url).pathname;
  const issuer = (reference: string) => reference === 'NEUTRAL_IDENTITY_ISSUER' ? 'https://identity.neutral.example.test' : undefined;
  for (const profile of ['starter', 'developer']) {
    // The selected Ory identity's captured callbacks authenticate this gateway; its HTTP protocol serves the pages.
    const { source, files } = await emittedGateway(agenticComposition, fixture, profile, issuer);
    expect(source).toContain('createPostgresApplicationApprovalGate');
    expect(source).toContain("import { callback as identityHttp } from './identity-http.generated.js';");
    expect(source).toContain('const approvalPage = await handleApprovalPage(request);');
    expect(files).toContain('identity-http.generated.ts');
  }
});

it('refuses an approval policy on a read or with an unbounded expiry', () => {
  const { Record, read } = neutralApplication();
  // A query handle has no requireApproval; the catalog refuses one that reaches the graph (below).
  expect('requireApproval' in read).toBe(false);
  expect(() => Record.update.requireApproval({ expiresIn: '30d', message: 'Change?' })).toThrow(/30s to 7d/u);
  expect(() => Record.update.requireApproval({ expiresIn: '15m', message: ' ' })).toThrow(/1 to 500 characters/u);
});

it('preserves an authored MCP call budget in the application graph', () => {
  const { application, Record } = neutralApplication();
  const rateLimits = {
    anonymous: { limit: 5, windowSeconds: 60 },
    principal: { limit: 15, windowSeconds: 60 },
    client: { limit: 50, windowSeconds: 120 },
  };
  expect(() => application.mcp('invalid-rate', {
    tools: [Record.delete],
    rateLimits: { ...rateLimits, anonymous: { limit: 0, windowSeconds: 60 } },
  })).toThrow(/MCP anonymous rate limit/u);
  application.mcp('records', { tools: [Record.delete], rateLimits });
  const graph = applicationGraphFor(application.composition);
  expect(graph?.nodes.find(node => node.kind === 'mcpServer')).toMatchObject({ rateLimits });
});

it('refuses at compile time a query whose graph declares approval', () => {
  const { application } = neutralApplication();
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected an authored graph.');
  const nodes = graph.nodes.map((node) => node.kind === 'query'
    ? { ...node, authority: { ...(node.authority ?? { classification: 'application-policy' as const, permissionIds: [], grantable: false, delegable: false, scope: { kind: 'all' as const } }), approval: { expiresIn: '15m', message: 'Read?' } } }
    : node);
  expect(() => compileApplicationOperationCatalog({ ...graph, nodes })).toThrow(/approval applies only to operations with effects/u);
});
