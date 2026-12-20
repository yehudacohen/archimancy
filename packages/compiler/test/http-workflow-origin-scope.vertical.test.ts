// typecast-file-boundary: the injected scope and the emitted route body exchange untyped runtime values that the assertions check.
// Executes the actual emitted invokeRoute body for a route that reads, looks up
// and recovers its origin route's workflow. Transport and gateway calls are
// injected; no listener, workflow engine or service runs.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileFunction } from 'node:vm';
import { pgTable, text } from 'drizzle-orm/pg-core';
import ts from 'typescript';
import { app, applicationGraphFor, EventLog, IdentityProvider, WorkflowEngine, WorkflowGateway, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { canonicalJsonV1String, canonicalJsonV1Value } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { expect, it, vi } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

const origin = { alias: 'original', requestIdempotencyKey: 'start-request', workflowIdempotencyKey: 'start-workflow' } as const;
const recovery = { expectedAttempt: 1, recoveryRequestId: 'recovery-one' } as const;
type WorkflowCall = (...args: unknown[]) => Promise<unknown>;
interface WorkflowRouteContext {
  readonly readOriginalWorkflowResult: WorkflowCall;
  readonly lookupWorkflowStart: WorkflowCall;
  readonly recoverOriginalWorkflow: WorkflowCall;
}

async function emittedWorkflowInvokeRoute(): Promise<string> {
  const application = app('workflow-scope', { namespace: 'workflow-scope' });
  application.profile('kubernetes', profile => profile.provide(WorkflowGateway, WorkflowGateway.kubernetes()));
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'workflow-scope',
    subject: 'owner', audience: ['workflow-scope'], catalogRevision: 'catalog-v1', authorityRevision: '0' }));
  application.provide(EventLog, { kind: 'nats-jetstream', name: 'events', namespace: 'workflow-scope', provision: false,
    servers: ['nats://events.workflow-scope.svc:4222'] });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'workflow-scope', workerTokenSecret: {
    apiVersion: 'v1', kind: 'Secret', name: 'workflow-scope-token', namespace: 'workflow-scope' } }));
  // The generated worker keeps its authority in the application's database.
  const entries = pgTable('entries', { id: text('id').primaryKey() });
  application.model(entries, { name: 'Entry', database: application.database.postgres('entries', { schema: { entries } }) });
  const Publish = workflow('fixture.publish.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) });
  const publish = application.workflow(Publish, { retries: 1 }, async () => ({ ok: true }));
  const api = application.http('api');
  const contract = { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) };
  const start = api.post('start', '/start', { ...contract, __generatedCalls: [publish], __generatedBindings: { publish } },
    async ({ input }) => publish.run(input, { idempotencyKey: input.id }));
  start.public();
  api.post('status', '/status', { input: contract.input, output: type({ state: 'string' }), workflowOrigins: { original: start } },
    async ({ input }, context) => ({ state: (await context.readOriginalWorkflowResult(publish, input, origin)).state })).public();
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored fixture');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('kubernetes'));
  const root = await mkdtemp(join(tmpdir(), 'archimancy-workflow-scope-emitted-'));
  try {
    await emitGeneratedApplicationHttpServers({ graph, outDir: root,
      entrypoint: new URL('./http-workflow-origin-scope.vertical.test.ts', import.meta.url).pathname });
    const source = await readFile(join(root, 'api', 'http.generated.ts'), 'utf8');
    const ast = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true);
    const invoke = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'invokeRoute');
    if (!invoke) throw new Error('Missing actual emitted invokeRoute');
    return invoke.getText(ast);
  } finally { await rm(root, { recursive: true, force: true }); }
}

function harness(source: string) {
  const principal = { id: 'owner', kind: 'human', authenticationMethod: 'test', audience: ['workflow-scope'],
    authorityRevision: '0', trustedContextDigest: 'sha256:context', admittedAt: '2026-11-24T00:00:00Z' };
  const gatewayCalls: { readonly method: string; readonly scope: { readonly invocationId: string; readonly admission: object } }[] = [];
  const lookupOriginalHttpWorkflow = vi.fn(async (scope: never, _origins: unknown, _workflow: unknown, _input: unknown,
    _origin: unknown, readResult = false) => {
    gatewayCalls.push({ method: readResult ? 'read' : 'lookup', scope });
    return readResult ? { state: 'ready', result: { ok: true } } : { state: 'unobserved' };
  });
  const recoverOriginalHttpWorkflow = vi.fn(async (scope: never) => {
    gatewayCalls.push({ method: 'recover', scope });
    return { ok: true };
  });
  const sandbox = {
    Object, URL, createHash, canonicalJsonV1String, canonicalJsonV1Value,
    readBody: (request: Request) => request.text(), parseJson: JSON.parse,
    validate: (_schema: unknown, input: unknown) => input, admitApplicationIdentity: async () => ({ principal, trustedContext: {} }),
    enforceMutationRateLimit: () => {}, requestIdempotencyKey: () => 'request-key', httpInvocationIdentity: () => 'invocation',
    // The admission helpers return a fresh object per call, as the real views do.
    createApplicationAdmissionContextV1: (value: object) => ({ ...value }), withApplicationAdmissionExecutionV1: (value: object) => ({ ...value }),
    validateApplicationAdmissionContextV1WithoutReceipt: (value: object) => ({ ...value }),
    validateApplicationAdmissionContextV1: (value: object) => ({ ...value }), applicationAdmissionInvocationView: (value: object) => Object.freeze({ ...value }),
    normalizedRequestOrigin: () => undefined, requiredEnv: () => 'unused', contextSecret: 'inert-context-secret',
    applicationRequestContextValues: () => ({}), applicationRelationalChangeScopes: () => undefined,
    contract: { application: 'workflow-scope', serverName: 'api', serverId: 'api', operationCatalog: { revision: 'catalog-v1' } },
    commandRuntime: undefined, sql: {}, assertCommandEffectAllowed: () => {},
    directOperationScope: new AsyncLocalStorage(), directWorkflowScope: new AsyncLocalStorage(),
    runApplicationTelemetryBoundary: (_value: unknown, run: () => unknown) => run(),
    operationAuthority: { authorize: async () => ({ allowed: true, receipt: { id: 'route-receipt' } }) },
    lookupOriginalHttpWorkflow, recoverOriginalHttpWorkflow,
    HttpFailure: class extends Error { constructor(readonly status: number, code: string) { super(code); } },
  };
  const invokeRoute = compileFunction(`return (${source});`, Object.keys(sandbox))(...Object.values(sandbox));
  const retained: WorkflowRouteContext[] = [];
  const route = (id: string, handler: (context: WorkflowRouteContext) => Promise<unknown>) => ({
    id, inputSchema: {}, outputSchema: {}, operationAliases: [], bindings: {}, responseHeaders: [],
    operation: { id: `archimancy://http/api/${id}`, authority: { classification: 'public' } },
    workflowOrigins: { original: 'start' },
    createHandler: () => async (_request: unknown, context: WorkflowRouteContext) => {
      retained.push(context);
      return handler(context);
    },
  });
  const call = (target: ReturnType<typeof route>) => invokeRoute(target, {}, new Request(`http://test/${target.id}`,
    { method: 'POST', body: JSON.stringify({ id: 'one' }) }), new URL(`http://test/${target.id}`), false);
  return { route, call, retained, gatewayCalls };
}

it('reads, looks up and recovers an origin workflow from inside its own emitted HTTP route', async () => {
  const f = harness(await emittedWorkflowInvokeRoute());
  const publish = {};
  const status = f.route('status', async context => ({
    read: await context.readOriginalWorkflowResult(publish, { id: 'one' }, origin),
    lookup: await context.lookupWorkflowStart(publish, { id: 'one' }, origin),
    recovered: await context.recoverOriginalWorkflow(publish, { id: 'one' }, origin, recovery),
  }));
  await expect(f.call(status)).resolves.toEqual({
    read: { state: 'ready', result: { ok: true } }, lookup: { state: 'unobserved' }, recovered: { ok: true },
  });
  expect(f.gatewayCalls.map(call => call.method)).toEqual(['read', 'lookup', 'recover']);
  for (const call of f.gatewayCalls) {
    expect(call.scope.invocationId).toBe('invocation');
    expect(call.scope.admission).toMatchObject({ authorizationReceipt: { id: 'route-receipt' } });
  }
});

it('refuses a retained route context outside its request or inside another request', async () => {
  const f = harness(await emittedWorkflowInvokeRoute());
  const publish = {};
  await f.call(f.route('status', async () => ({ ok: true })));
  const [escaped] = f.retained;
  if (!escaped) throw new Error('Missing retained context');
  const read = escaped.readOriginalWorkflowResult;
  expect(() => read(publish, { id: 'one' }, origin)).toThrow('Workflow result read escaped its authenticated HTTP scope.');
  const other = f.route('other', async () => {
    const lookup = escaped.lookupWorkflowStart;
    const recover = escaped.recoverOriginalWorkflow;
    expect(() => lookup(publish, { id: 'one' }, origin)).toThrow('Workflow lookup escaped its authenticated HTTP scope.');
    expect(() => recover(publish, { id: 'one' }, origin, recovery)).toThrow('Workflow recovery escaped its authenticated HTTP scope.');
    return { ok: true };
  });
  await expect(f.call(other)).resolves.toEqual({ ok: true });
  expect(f.gatewayCalls).toEqual([]);
});
