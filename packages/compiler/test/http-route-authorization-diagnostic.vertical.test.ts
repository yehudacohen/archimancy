import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('names a workflow-only route admission denial before handler construction without exposing private decision material', async () => {
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const directory = await mkdtemp(join(tmpdir(), 'neutral-http-denial-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph: discovered.value.graph, entrypoint, outDir: directory, executionTarget: 'local' });
    const artifact = artifacts[0]; if (!artifact) throw new Error('Missing genuine emitted HTTP server');
    const source = await readFile(join(directory, artifact.name, 'http.generated.ts'), 'utf8');
    const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
    const selected = manifest.spec.routes.find((route: { workflows: string[] }) => route.workflows.length === 1);
    expect(selected.operations).toEqual([]); expect(selected.workflows).toEqual(['native.lifetime.echo.v1']);
    // Execute the complete, unmodified emitted invokeRoute and diagnostic/class
    // declarations. Only external services are inert; no copied branch body.
    const parsed = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declaration = (name: string) => {
      const value = parsed.statements.find(value => (ts.isFunctionDeclaration(value) || ts.isClassDeclaration(value)) && value.name?.text === name);
      if (!value) throw new Error('Missing emitted declaration ' + name); return value.getText(parsed);
    };
    let decision: { allowed: boolean; code?: unknown; message?: string; receipt?: object } = { allowed: false, code: 'AUTHORIZATION_NO_GRANT', message: 'neutral-private-secret' };
    let handlers = 0, gatewayDispatches = 0, throwLogger = false;
    const logs: string[] = [], requests: { operationId: string; transport: string }[] = [];
    const principal = { id: 'neutral-private-principal', identity: { id: 'neutral-private-identity' }, audience: [manifest.spec.application], trustedContextDigest: 'sha256:neutral-context' };
    const passthrough = (value: unknown) => value;
    const bindings = {
      contract: { application: manifest.spec.application, serverId: manifest.spec.server, serverName: 'api', operationCatalog: { revision: manifest.spec.operationCatalogRevision } },
      console: { info: (value: string) => { if (throwLogger) throw new Error('neutral-logger-failed'); logs.push(value); } },
      readBody: async () => new Uint8Array(), admitApplicationIdentity: async () => ({ principal, trustedContext: { secret: 'neutral-private-context' } }),
      enforceMutationRateLimit: () => {}, parseJson: () => ({ id: 'neutral-private-input' }), validate: (_schema: object, value: unknown) => value,
      requestIdempotencyKey: () => 'neutral-private-key', httpInvocationIdentity: () => 'neutral-invocation',
      validateApplicationAdmissionContextV1WithoutReceipt: passthrough, withApplicationAdmissionExecutionV1: passthrough,
      createApplicationAdmissionContextV1: passthrough, applicationAdmissionInvocationView: passthrough,
      validateApplicationAdmissionContextV1: passthrough, normalizedRequestOrigin: () => undefined,
      createHash, canonicalJsonV1String: JSON.stringify,
      operationAuthority: { authorize: async (request: { operationId: string; transport: string }) => { requests.push(request); return decision; } },
      commandRuntime: undefined,
      directOperationScope: { run: (_scope: unknown, run: () => unknown) => run() }, directWorkflowScope: { run: (_scope: unknown, run: () => unknown) => run() },
      runApplicationTelemetryBoundary: (_scope: unknown, run: () => unknown) => run(),
    };
    // typecast: Exact emitted declarations are executed below; this is the checked request-call signature.
    const invoke = new Function(...Object.keys(bindings), declaration('HttpFailure') + '\n' + declaration('rejectHttpRouteAuthorization')
      + '\n' + declaration('invokeRoute') + '\nreturn invokeRoute;')(...Object.values(bindings)) as
      (route: object, params: object, request: Request, url: URL, runtimeProtocol: boolean) => Promise<unknown>;
    const route = { id: selected.id, operation: { id: selected.operationId }, inputSchema: {}, outputSchema: {}, bindings: {}, responseHeaders: [],
      authorize: () => true, createHandler: () => { handlers += 1; return async () => { gatewayDispatches += 1; return { accepted: true }; }; } };
    const request = new Request('http://127.0.0.1/workflow-echo', { method: 'POST' }), url = new URL(request.url);
    await expect(invoke(route, {}, request, url, false)).rejects.toMatchObject({ status: 403, code: 'authorization_denied' });
    expect(handlers).toBe(0); expect(gatewayDispatches).toBe(0);
    expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ operationId: selected.operationId, transport: 'http' });
    expect(logs).toHaveLength(1); expect(JSON.parse(logs[0] ?? '')).toEqual({ event: 'archimancy-http-authorization-denied',
      phase: 'http-route-admission', server: manifest.spec.server, route: selected.id, operation: selected.operationId,
      code: 'AUTHORIZATION_NO_GRANT', applicationPolicyAllowed: true });
    expect(logs.join('')).not.toContain('neutral-private');
    for (const code of ['AUTHORIZATION_POLICY_DENIED', 'AUTHORIZATION_SCOPE_EMPTY', 'AUTHORIZATION_CONTEXT_MISMATCH']) {
      decision = { allowed: false, code, message: 'neutral-private-secret' };
      await expect(invoke(route, {}, request, url, false)).rejects.toMatchObject({ status: 403, code: 'authorization_denied' });
      expect(JSON.parse(logs.at(-1) ?? '').code).toBe(code);
    }
    decision = { allowed: false, code: 'password=neutral-private-secret', message: 'neutral-private-secret' };
    await expect(invoke(route, {}, request, url, false)).rejects.toMatchObject({ status: 403 });
    expect(JSON.parse(logs.at(-1) ?? '').code).toBe('AUTHORIZATION_DENIAL_UNCLASSIFIED'); expect(logs.join('')).not.toContain('neutral-private');
    throwLogger = true; await expect(invoke(route, {}, request, url, false)).rejects.toMatchObject({ status: 403, code: 'authorization_denied' });
    throwLogger = false; const before = logs.length; decision = { allowed: true, receipt: {} };
    await expect(invoke(route, {}, request, url, false)).resolves.toEqual({ accepted: true });
    expect(handlers).toBe(1); expect(gatewayDispatches).toBe(1); expect(logs).toHaveLength(before);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60000);
