// Neutral selected-graph metadata only. No discovery Worker, child process,
// provider, credential issuance or native admission is run by this suite.
import * as nodeCrypto from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as nodeZlib from 'node:zlib';
import { app, applicationGraphFor, EventLog, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import * as queryRuntime from '@archimancy/archimancy/query-runtime';
import * as schemaFailureRuntime from '@archimancy/archimancy/schema-validation-runtime';
import type { ApplicationGatewayNode, ApplicationGraph, ApplicationGraphNode, ApplicationQueryNode } from '@archimancy/core';
import * as core from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1, validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { ApplicationAuthorityService, type ApplicationOperationAuthorizationRequest, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import * as runtime from '@archimancy/runtime';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import * as schemaRuntime from '@archimancy/sdk/schema-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationOperationInputDigest } from '../../archimancy/src/application-operation-runtime.js';
import { createApplicationLocalQueryWorkflowObservationExecution } from '../../archimancy/src/query-runtime.js';
import { resolveArchimancyLocalWorkflowGatewayEndpoint } from '../../server/src/local-resource.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { applicationQueryWorkflowObservationContracts } from '../src/application-query-workflow-observation-contracts.js';
import { generatedApplicationQueryWorkflowObservationSource } from '../src/application-query-workflow-observation-source.js';
import { generatedGatewaySource, writeQueryCallbackModule } from '../src/application-reactive/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { applicationQueryWorkflowObservationCallers } from '../src/application-workflows/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const application = app('neutral-selected-query-observer', { namespace: 'neutral-observer' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'neutral-observer' }));
  application.profile('local', profile => {
    profile.provide(WorkflowGateway, WorkflowGateway.local());
    profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-observer-events', namespace: 'neutral-observer', provision: true }));
  });
  const records = pgTable('neutral_observer_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('main', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Root = application.workflow('neutral.observe-root.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) }, async input => input);
  const Read = Record.view({ database, input: type({ run: 'string' }), output: type({ phase: 'string' }), authorize: () => true }, async function status() { return { phase: 'Running' }; });
  application.gateway('inspection', { queries: [Read] });
  application.role('starter').can(Root); application.role('reader').can(Read);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored graph');
  const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
  const query = selected.nodes.find(node => node.kind === 'query' && node.name === 'Record.status');
  const workflow = selected.nodes.find(node => node.kind === 'workflow' && node.name === Root.definition.id);
  const handler = selected.nodes.find(node => node.kind === 'workflowHandler' && node.workflow.nodeId === workflow?.id);
  const worker = selected.nodes.find(node => node.kind === 'workflowWorker' && node.handlers.some(ref => ref.nodeId === handler?.id));
  if (query?.kind !== 'query' || workflow?.kind !== 'workflow' || handler?.kind !== 'workflowHandler' || worker?.kind !== 'workflowWorker') throw new Error('Missing selected query/workflow');
  const bound: ApplicationQueryNode = { ...query, workflowObservationBindings: [{ identifier: 'Root', workflow: { nodeId: workflow.id },
    workflowEngine: handler.workflowEngine, methods: ['attach', 'observe'] }] };
  const graph = replaceNode(selected, bound);
  const gateway = graph.nodes.find(node => node.kind === 'gateway' && node.queries.some(ref => ref.nodeId === query.id));
  if (gateway?.kind !== 'gateway') throw new Error('Missing selected gateway');
  const catalog = { ...compileApplicationOperationCatalog(graph), state: 'active' as const }; // typecast: Source fixture activates its isolated in-memory catalog only.
  return { graph, gateway, catalog, query: bound, workflow, handler, worker };
}
function replaceNode(graph: ApplicationGraph, node: ApplicationGraphNode): ApplicationGraph {
  return { ...graph, nodes: graph.nodes.map(current => current.id === node.id ? node : current) };
}
function gatewayIn(graph: ApplicationGraph, id: string): ApplicationGatewayNode {
  const gateway = graph.nodes.find(node => node.id === id);
  if (gateway?.kind !== 'gateway') throw new Error('Missing gateway'); return gateway;
}

it('resolves one exact query/operation/workflow/handler/worker and shares that edge with the receiver grant', () => {
  const f = fixture();
  const [contract] = applicationQueryWorkflowObservationContracts(f.graph, f.gateway, f.catalog);
  const operation = f.catalog.operations.find(value => value.kind === 'query' && value.placement.nodeId === f.query.id);
  expect(contract).toEqual({ queryId: f.query.publicId ?? `${f.query.name}.${f.query.version}`, queryNodeId: f.query.id,
    application: f.graph.metadata.name, operation, catalogRevision: f.catalog.revision, audience: f.gateway.id,
    timeoutMs: f.query.budgets.timeoutMs, bindings: [{ identifier: 'Root', contract: f.workflow.name, version: f.workflow.contract.version,
      workflowNodeId: f.workflow.id, workerNodeId: f.worker.id }] });
  expect(Object.isFrozen(contract)).toBe(true); expect(Object.isFrozen(contract?.bindings)).toBe(true);
  const [caller] = applicationQueryWorkflowObservationCallers(f.graph, f.worker, f.catalog);
  expect(caller?.queryObservations).toEqual([{ contract: f.workflow.name, application: f.graph.metadata.name,
    audience: f.gateway.id, target: operation?.authority.defaultScope, queryOperationId: operation?.id,
    queryVersion: operation?.version, catalogRevision: f.catalog.revision }]);
  expect(JSON.stringify(contract)).not.toMatch(/token|credential|authorizationReceipt/u);
});

it('keeps a query without observation edges ordinary and grants nothing to an unrelated worker', () => {
  const f = fixture();
  const { workflowObservationBindings: _bindings, ...ordinary } = f.query;
  const graph = replaceNode(f.graph, ordinary);
  expect(applicationQueryWorkflowObservationContracts(graph, f.gateway, f.catalog)).toEqual([]);
  expect(applicationQueryWorkflowObservationCallers(f.graph, { ...f.worker, id: 'workflowWorker.unrelated' }, f.catalog)).toEqual([]);
});

it('refuses missing, duplicate, wrong-version or foreign-application catalog selections instead of dropping the edge', () => {
  const f = fixture(); const operation = f.catalog.operations.find(value => value.kind === 'query' && value.placement.nodeId === f.query.id);
  if (!operation) throw new Error('Missing operation');
  for (const catalog of [
    { ...f.catalog, application: 'foreign' },
    { ...f.catalog, operations: f.catalog.operations.filter(value => value !== operation) },
    { ...f.catalog, operations: [...f.catalog.operations, operation] },
    { ...f.catalog, operations: f.catalog.operations.map(value => value === operation ? { ...value, version: 'v999' } : value) },
  ]) expect(() => applicationQueryWorkflowObservationContracts(f.graph, f.gateway, catalog)).toThrow('OBSERVATION_CATALOG_MISSING');
});

it('refuses a missing/duplicate selected handler or worker and an engine mismatch before producing any grant', () => {
  const f = fixture();
  const graphs = [
    { ...f.graph, nodes: f.graph.nodes.filter(node => node.id !== f.handler.id) },
    { ...f.graph, nodes: [...f.graph.nodes, { ...f.handler, id: 'handler.duplicate' }] },
    { ...f.graph, nodes: f.graph.nodes.filter(node => node.id !== f.worker.id) },
    { ...f.graph, nodes: [...f.graph.nodes, { ...f.worker, id: 'worker.duplicate' }] },
    replaceNode(f.graph, { ...f.worker, workflowEngine: { ...f.worker.workflowEngine, nodeId: 'provider.foreign' } }),
    replaceNode(f.graph, { ...f.handler, workflowEngine: { ...f.handler.workflowEngine, nodeId: 'provider.foreign' } }),
  ];
  for (const graph of graphs) expect(() => applicationQueryWorkflowObservationContracts(graph, f.gateway, f.catalog)).toThrow(/OBSERVATION_(BINDING|WORKER)_INVALID/u);
  // The actual receiver derivation uses the same refusal, not a second looser lookup.
  const missingHandler = graphs[0]; if (!missingHandler) throw new Error('Missing negative graph');
  expect(() => applicationQueryWorkflowObservationCallers(missingHandler, f.worker, f.catalog)).toThrow('OBSERVATION_BINDING_INVALID');
});

it('refuses duplicate graph/query identities and lookalike gateways rather than granting by name', () => {
  const f = fixture();
  expect(() => applicationQueryWorkflowObservationContracts({ ...f.graph, nodes: [...f.graph.nodes, f.workflow] }, f.gateway, f.catalog)).toThrow('OBSERVATION_GRAPH_INVALID');
  expect(() => applicationQueryWorkflowObservationContracts(f.graph, { ...f.gateway }, f.catalog)).toThrow('OBSERVATION_GRAPH_INVALID');
  const gateway = { ...f.gateway, queries: [...f.gateway.queries, ...f.gateway.queries] };
  const graph = replaceNode(f.graph, gateway);
  expect(() => applicationQueryWorkflowObservationContracts(graph, gatewayIn(graph, gateway.id), f.catalog)).toThrow('OBSERVATION_GRAPH_INVALID');
});

it('refuses duplicate capture identifiers and non-attach/observe methods', () => {
  const f = fixture(); const binding = f.query.workflowObservationBindings?.[0];
  if (!binding) throw new Error('Missing binding');
  const mutating = { ...binding }; Reflect.set(mutating, 'methods', ['dispatch']);
  for (const bindings of [[binding, binding], [{ ...binding, identifier: 'ns.Root' }], [mutating]]) {
    const graph = replaceNode(f.graph, { ...f.query, workflowObservationBindings: bindings });
    expect(() => applicationQueryWorkflowObservationContracts(graph, f.gateway, f.catalog)).toThrow('OBSERVATION_BINDING_INVALID');
  }
});

function generated(f: ReturnType<typeof fixture>) {
  const environment = createApplicationRequiredNativeEnvironment();
  const hash = createHash('sha256').update(f.query.id).digest('hex').slice(0, 12);
  const names = { moduleName: `run-${hash}`, variableName: `callback_run_${hash}` };
  const source = generatedApplicationQueryWorkflowObservationSource({ graph: f.graph, gateway: f.gateway, catalog: f.catalog,
    environment, callback: () => names });
  if (!source) throw new Error('Missing observer source');
  return { source, names, environment };
}

it('executes the generated sender initializer, real callback factory, signed envelope and current authority receipt without authoring replay', async () => {
  const f = fixture(), emitted = generated(f);
  const root = await mkdtemp(join(await workspaceScratchRoot(), '.neutral-observation-sender-'));
  const admittedAt = new Date().toISOString(), input = { run: 'neutral-signed-reference', admittedAt };
  const runSource = `async ({input}) => { const run = await Root.attach({provider:'workflow',workflow:Root.definition.id,run:input.run}, input.admittedAt); return {phase:(await run.observe()).phase}; }`;
  try {
    await writeQueryCallbackModule(root, emitted.names.moduleName, runSource, { source: 'const Root = application.workflow("unavailable-authoring-runtime");', resolveDir: process.cwd() }, f.query, f.graph);
    const factorySource = await readFile(join(root, `${emitted.names.moduleName}.generated.ts`), 'utf8');
    expect(factorySource).not.toContain('.workflow(');
    // static-import-exception: loads a module generated during this test.
    const factory = await import(`data:text/javascript;base64,${Buffer.from(factorySource).toString('base64')}`);
    const manifest = applicationStaticAuthorityManifest(f.graph); if (!manifest) throw new Error('Missing manifest');
    const authority = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
    await authority.reconcileStaticAuthorityManifest(manifest, f.catalog.revision, []);
    const contract = applicationQueryWorkflowObservationContracts(f.graph, f.gateway, f.catalog)[0];
    if (!contract) throw new Error('Missing contract');
    const principal = { ...testApplicationPrincipal('neutral-reader', { catalogRevision: f.catalog.revision }), roles: ['reader', 'starter'], audience: [f.gateway.id] };
    const admission = createApplicationRequestAdmissionContextV1({ admission: { principal, trustedContext: {} }, operation: { id: contract.operation.id, transport: 'http' }, correlationId: 'neutral-sender' });
    const allowed = await authority.authorize({ application: f.catalog.application, catalog: f.catalog, operation: contract.operation,
      principal, target: contract.operation.authority.defaultScope, audience: f.gateway.id,
      transport: 'http', inputDigest: applicationOperationInputDigest(input), trustedContextDigest: admission.trustedContext.digest });
    if (!allowed.allowed) throw new Error(allowed.code);
    const secret = 'neutral-sender-internal-key-at-least-32-bytes';
    const codec = createSignedEnvelopeCodec({ purpose: 'archimancy.workflow-gateway-admission/v1',
      keys: staticSignedEnvelopeKeyProvider({ current: { id: 'application-internal-operation', key: signedEnvelopeUtf8Key(secret) } }),
      validatePayload: value => validateApplicationAdmissionContextV1(value), maximumEncodedBytes: 32768, maximumLifetimeMs: 60000 });
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      const headers = new Headers(options.headers);
      const sealed = headers.get('x-archimancy-workflow-admission'); if (!sealed) throw new Error('Missing sealed admission');
      const decoded = await codec.verify(sealed);
      expect(decoded.payload.authorizationReceipt).toEqual(allowed.receipt);
      expect(decoded.payload.operation).toEqual({ id: contract.operation.id, transport: 'http' });
      expect(decoded.payload.trustedContext.digest).toBe(admission.trustedContext.digest);
      expect(headers.get('authorization')).toBe('Bearer neutral-own-reader-token');
      expect(options.method).toBe('GET'); expect(options.redirect).toBe('error');
      return new Response(JSON.stringify({ phase: 'Running', admittedAt }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetch);
    const declared = `http://${f.worker.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}:${f.worker.deployment.healthPort + 1}`;
    const environment: Record<string, string> = { ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret,
      ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN: 'neutral-own-reader-token', ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS: JSON.stringify({ [declared]: 'http://127.0.0.1:24572' }) };
    const bindings = { createApplicationLocalQueryWorkflowObservationExecution, validateApplicationAdmissionContextV1,
      createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider, resolveArchimancyLocalWorkflowGatewayEndpoint,
      requiredEnv: (name: string) => { const value = environment[name]; if (!value) throw new Error('Missing selected slot'); return value; },
      [`create_${emitted.names.variableName}`]: factory.createCallback };
    // Execute the entire generated initializer/execute adapter. Imports are
    // supplied as real source functions; no compiler/native child is launched.
    const api = new Function(...Object.keys(bindings), `${emitted.source.declarations}\nreturn { callback: ${emitted.names.variableName}, ${emitted.source.execute('ordinary')} };`)(...Object.values(bindings));
    const execution = { query: { id: contract.queryId }, identity: { admission }, authorizationReceipt: allowed.receipt };
    await expect(api.execute(execution, () => api.callback({ input }))).resolves.toEqual({ phase: 'Running' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(call => call[0])).toEqual(Array(2).fill(`http://127.0.0.1:24572/v1/workflows/${f.workflow.name}/runs/neutral-signed-reference`));
    expect(() => api.callback({ input })).toThrow('SCOPE_CLOSED');
    await expect(api.execute({ ...execution, authorizationReceipt: { ...allowed.receipt, audience: 'foreign' } }, () => api.callback({ input }))).rejects.toThrow('ADMISSION_INVALID');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(emitted.environment.manifest().environmentNames).toEqual(['ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN', 'ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('registers no observer slots for ordinary queries and rejects unsafe callback module identities', () => {
  const f = fixture(), environment = createApplicationRequiredNativeEnvironment();
  const { workflowObservationBindings: _bindings, ...query } = f.query;
  expect(generatedApplicationQueryWorkflowObservationSource({ graph: replaceNode(f.graph, query), gateway: f.gateway, catalog: f.catalog,
    environment, callback: () => { throw new Error('Ordinary callback must stay unchanged'); } })).toBeUndefined();
  expect(environment.manifest().environmentNames).toEqual([]);
  expect(() => generatedApplicationQueryWorkflowObservationSource({ graph: f.graph, gateway: f.gateway, catalog: f.catalog,
    environment, callback: () => ({ moduleName: '../foreign', variableName: 'invalid-variable' }) })).toThrow('OBSERVATION_CALLBACK_INVALID');
  expect(environment.manifest().environmentNames).toEqual([]);
});


it('connects factory imports, invocation scope and subscription refusal in the complete generated Local gateway entry', () => {
  const f = fixture(), environment = createApplicationRequiredNativeEnvironment();
  const source = generatedGatewaySource(f.graph, f.gateway, [f.query], [], [], f.catalog, undefined, [], 'local', environment);
  const file = ts.createSourceFile('gateway.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const parsed = ts.transpileModule(source, { fileName: 'gateway.generated.ts', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  expect(parsed.diagnostics?.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error) ?? []).toEqual([]);
  const names = generated(f).names;
  const factories = file.statements.filter(ts.isImportDeclaration).filter(statement => ts.isStringLiteral(statement.moduleSpecifier)
    && statement.moduleSpecifier.text === `./${names.moduleName}.generated.js`);
  expect(factories).toHaveLength(1);
  const factory = factories[0];
  const bindings = factory?.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) throw new Error('Missing generated callback factory import');
  expect(bindings.elements.map(element => [element.propertyName?.text, element.name.text]))
    .toEqual([['createCallback', `create_${names.variableName}`]]);
  expect(source).toContain(`const ${names.variableName} = gatewayWorkflowObservation.callback(`);
  expect(source).toContain('execute: (execution, run) => gatewayWorkflowObservation.run(');
  expect(source).toContain("subscriptionBehavior: 'unsupported'");
  expect(source).not.toContain('unavailable-authoring-runtime');
  expect(source).not.toContain('.attach =');
  for (const name of ['ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN', 'ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS']) {
    expect(environment.manifest().environmentNames).toContain(name);
  }
  // A complete generated entry must not declare an import binding twice. This
  // catches integration collisions missed by executing only the initializer.
  const imported = file.statements.filter(ts.isImportDeclaration).flatMap(statement => {
    const clause = statement.importClause, named = clause?.namedBindings;
    return [...(clause?.name ? [clause.name.text] : []), ...(named && ts.isNamedImports(named) ? named.elements.map(element => element.name.text)
      : named && ts.isNamespaceImport(named) ? [named.name.text] : [])];
  });
  expect(new Set(imported).size).toBe(imported.length);
});


// typecast: fixed authored callback signature vocabulary, not external input.
it.each((['request', 'input-context'] as const).flatMap(invocation => (['baseline', 'no-scope', 'wrong-audience', 'missing-factory'] as const)
  .map(mode => ({ invocation, mode }))))('executes the complete generated sender entry invocation=$invocation mode=$mode over inert ports', async ({ invocation, mode }) => {
  const base = fixture(), query = { ...base.query, handlerInvocation: invocation };
  const graph = replaceNode(base.graph, query);
  const f = { ...base, graph, query, gateway: gatewayIn(graph, base.gateway.id) };
  const emitted = generated(f), environment = createApplicationRequiredNativeEnvironment();
  let source = generatedGatewaySource(f.graph, f.gateway, [f.query], [], [], f.catalog, undefined, [], 'local', environment);
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.neutral-qwo-complete-entry-'));
  const admittedAt = new Date().toISOString(), input = { run: 'neutral-signed-run' };
  const secret = 'neutral-complete-entry-private-key-at-least-32-bytes';
  const principal = { ...testApplicationPrincipal('neutral-entry-reader', { catalogRevision: f.catalog.revision }),
    roles: ['reader', 'starter'], audience: [f.gateway.id] };
  const manifest = applicationStaticAuthorityManifest(f.graph); if (!manifest) throw new Error('Missing neutral authority');
  const authority = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
  await authority.reconcileStaticAuthorityManifest(manifest, f.catalog.revision, []);
  const codec = createSignedEnvelopeCodec({ purpose: 'archimancy.workflow-gateway-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({ current: { id: 'application-internal-operation', key: signedEnvelopeUtf8Key(secret) } }),
    validatePayload: value => validateApplicationAdmissionContextV1(value), maximumEncodedBytes: 32768, maximumLifetimeMs: 60000 });
  const authorizations: string[] = [];
  const authorityPort = {
    prepare: vi.fn(async () => {}),
    admitPrincipal: async (_input: unknown, trustedContextDigest: string) => ({ ...principal, trustedContextDigest }),
    async authorize(request: ApplicationOperationAuthorizationRequest) {
      authorizations.push(request.operationId);
      const operation = f.catalog.operations.find(value => value.id === request.operationId);
      if (!operation) throw new Error('NEUTRAL_UNKNOWN_OPERATION');
      const decision = await authority.authorize({ ...request, application: f.catalog.application, catalog: f.catalog, operation });
      if (!decision.allowed) throw new Error(`NEUTRAL_ENTRY_AUTHORIZATION_REFUSED: ${decision.code}`);
      return decision;
    },
  };
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    const headers = new Headers(options.headers), sealed = headers.get('x-archimancy-workflow-admission');
    if (!sealed) throw new Error('NEUTRAL_MISSING_SIGNED_ADMISSION');
    const decoded = (await codec.verify(sealed)).payload;
    expect(options.method).toBe('GET'); expect(options.redirect).toBe('error');
    expect(headers.get('authorization')).toBe('Bearer neutral-entry-reader-token');
    expect(decoded.authorizationReceipt?.operationId).toBe(authorizations.at(-1));
    expect(decoded.principal.id).toBe(principal.id);
    return new Response(JSON.stringify({ phase: 'Running', admittedAt }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetch);
  const endpoint = `http://${f.worker.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}:${f.worker.deployment.healthPort + 1}`;
  const slots: Record<string, string> = {
    ARCHIMANCY_CURSOR_SECRET: 'neutral-entry-cursor-secret-at-least-32-bytes',
    ARCHIMANCY_CONTEXT_SECRET: 'neutral-entry-context-secret-at-least-32-bytes',
    ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret,
    ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN: 'neutral-entry-reader-token',
    ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS: JSON.stringify({ [endpoint]: 'http://127.0.0.1:24572' }),
  };
  for (const name of environment.manifest().environmentNames) {
    if (/^ARCHIMANCY_DATABASE_[A-Z0-9_]+_URL$/u.test(name)) slots[name] = 'postgres://neutral:unused@127.0.0.1:24573/neutral';
  }
  const sql = Object.assign(async () => [], { unsafe: vi.fn(async () => []), end: vi.fn(async () => {}) });
  const relational = { admittedContext: { values: {}, digestSecret: 'neutral-qwo-secret' }, database: () => ({}), snapshot: async (_binding: unknown, use: () => Promise<unknown>) => ({ value: await use(), sequence: 0 }) };
  const listeners: string[] = [];
  const server = { once: (_name: string, _callback: () => void) => server,
    prependListener: (_name: string, _callback: () => void) => server,
    listen: () => { listeners.push('listen'); return server; }, close: (done: () => void) => { listeners.push('close'); done(); } };
  let api: { gateway: ReturnType<typeof queryRuntime.createApplicationQueryGateway>; queries: readonly { run: (...args: unknown[]) => Promise<unknown> }[]; shutdown: () => Promise<void> } | undefined;
  try {
    const signature = invocation === 'request' ? '{input}' : 'input';
    const runSource = `async (${signature}) => { const run = await Root.attach({provider:'workflow',workflow:Root.definition.id,run:input.run}, ${JSON.stringify(admittedAt)}); return {phase:(await run.observe()).phase}; }`;
    await writeQueryCallbackModule(directory, emitted.names.moduleName, runSource,
      { source: 'const Root = application.workflow("NEUTRAL_MUST_NOT_REPLAY");', resolveDir: process.cwd() }, f.query, f.graph);
    const factorySource = await readFile(join(directory, `${emitted.names.moduleName}.generated.ts`), 'utf8');
    // static-import-exception: loads a module generated during this test.
    const factory = await import(`data:text/javascript;base64,${Buffer.from(factorySource).toString('base64')}`);
    let retainedObserver: unknown;
    const factoryPort = { createCallback: (bindings: Readonly<Record<string, unknown>>) => {
      retainedObserver = bindings.Root; return factory.createCallback(bindings);
    } };
    const imports = new Map<string, unknown>([
      ['node:crypto', nodeCrypto], ['node:zlib', nodeZlib], ['node:http', { createServer: () => server }],
      ['@archimancy/core', core], ['@archimancy/runtime', runtime], ['@archimancy/sdk/schema-runtime', schemaRuntime],
      ['@archimancy/archimancy/schema-validation-runtime', schemaFailureRuntime],
      ['@archimancy/archimancy/query-runtime', { ...queryRuntime, createApplicationRelationalContext: (input: { readonly admittedContext?: unknown }) => ({ ...relational, admittedContext: input?.admittedContext ?? { values: {}, digestSecret: 'neutral-qwo-secret' } }) }],
      ['@archimancy/runtime-postgres/query-runtime', { createApplicationPostgresQueryRuntime: () => ({ client: sql, database: {} }) }],
      ['@archimancy/operations', { createApplicationOperationAuthorityRuntime: () => authorityPort }],
      ['@archimancy/server/local-resource', { resolveArchimancyLocalWorkflowGatewayEndpoint }],
      ['./authentication.generated.js', { callback: async () => ({ principal, trustedContext: {} }) }],
      [`./${emitted.names.moduleName}.generated.js`, factoryPort],
      [`./authorize-${createHash('sha256').update(f.query.id).digest('hex').slice(0, 12)}.generated.js`, { callback: async () => true }],
    ]);
    const load = (name: string) => {
      if (!imports.has(name)) throw new Error(`NEUTRAL_UNEXPECTED_ENTRY_IMPORT: ${name}`);
      return imports.get(name);
    };
    if (mode === 'no-scope') {
      const hook = emitted.source.execute('ordinary'); expect(source).toContain(hook);
      source = source.replace(hook, '');
    } else if (mode === 'wrong-audience') {
      const before = `audience: ${JSON.stringify(f.gateway.id)}`;
      expect(emitted.source.declarations).toContain(before);
      source = source.replace(emitted.source.declarations, emitted.source.declarations.replace(before, 'audience: "neutral-foreign"'));
    } else if (mode === 'missing-factory') {
      const declaration = emitted.source.imports.find(value => value.includes(`./${emitted.names.moduleName}.generated.js`));
      if (!declaration) throw new Error('NEUTRAL_FACTORY_IMPORT_MISSING');
      expect(source).toContain(declaration); source = source.replace(declaration, '');
    }
    const rendered = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    // Execute every statement in the complete emitted module. Only imports,
    // SQL/context and listener ports are supplied above; no AST function slice.
    // Query gateway/schema/observer/codec/authorizer implementations are real.
    const startEntry = () => new Function('require', 'exports', 'process', `${rendered};return { gateway, queries, shutdown };`)(load, {}, {
      env: slots, once: () => {},
    });
    if (mode === 'missing-factory') {
      expect(startEntry).toThrow(ReferenceError); expect(fetch).not.toHaveBeenCalled(); return;
    }
    api = startEntry();
    if (!api) throw new Error('NEUTRAL_ENTRY_NOT_CREATED');
    expect(listeners).toEqual(['listen']);
    const queryId = f.query.publicId ?? `${f.query.name}.${f.query.version}`;
    if (mode === 'no-scope' || mode === 'wrong-audience') {
      await expect(api.gateway.snapshot(new Request('http://query.neutral'), queryId, input))
        .rejects.toThrow(mode === 'no-scope' ? 'SCOPE_CLOSED' : 'ADMISSION_INVALID');
      expect(fetch).not.toHaveBeenCalled(); return;
    }
    const snapshot = await api.gateway.snapshot(new Request('http://query.neutral'), queryId, input);
    expect(snapshot).toMatchObject({ value: { phase: 'Running' }, capability: 'resetOnly' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(authorizations).toHaveLength(1);
    if (!retainedObserver || typeof retainedObserver !== 'object') throw new Error('NEUTRAL_OBSERVER_NOT_CAPTURED');
    const attach = Reflect.get(retainedObserver, 'attach');
    if (typeof attach !== 'function') throw new Error('NEUTRAL_ATTACH_NOT_CAPTURED');
    await expect(attach({ provider: 'workflow', workflow: f.workflow.name, run: input.run }, admittedAt)).rejects.toThrow('SCOPE_CLOSED');
    const callback = api.queries[0]; if (!callback) throw new Error('NEUTRAL_QUERY_NOT_REGISTERED');
    await expect(callback.run(relational, principal, input)).rejects.toThrow('SCOPE_CLOSED');
    await expect(api.gateway.subscribe(new Request('http://query.neutral'), queryId, input, snapshot.cursor)[Symbol.asyncIterator]().next())
      .rejects.toThrow('SUBSCRIPTION_UNSUPPORTED');
    await expect(api.gateway.snapshot(new Request('http://query.neutral'), queryId, { run: 42 })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await api?.shutdown(); await rm(directory, { recursive: true, force: true });
    expect(listeners).toEqual(api ? ['listen', 'close'] : []);
    expect(sql.end).toHaveBeenCalledTimes(api ? 2 : 0);
  }
});
