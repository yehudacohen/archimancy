// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Executes the actual emitted invokeRoute body with canonical authority and the
// owning command kernel. All transport/SQL is injected; no listener/service.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { app, applicationGraphFor, IdentityProvider } from '../../archimancy/src/index.js';
import { canonicalJsonV1String, canonicalJsonV1Value, type ApplicationAuthorizationReceipt,
  type ApplicationOperationCatalog, type ApplicationOperationDescriptor, type ApplicationPrincipal } from '@archimancy/core';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '../../operations/src/index.js';
import { functionNativePostgresModelTransactionRuntime, assertCommandEffectAllowed,
  withApplicationNativeResultLookup } from '../../archimancy/src/model-command-postgres-runtime.js';
import { withApplicationNativeModelClients, withApplicationNativeModelReadClients, withApplicationNativeModelReadOnlyPolicy, withApplicationNativeModelTransactionRuntime,
  editApplicationNativeModelObject, getApplicationNativeModelObject } from '../../archimancy/src/native-model-execution.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

const sqlState = vi.hoisted(() => ({ transaction: undefined as ApplicationPostgresTransactionSql | undefined }));
vi.mock('../../archimancy/src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => ({ begin: async (work: (transaction: ApplicationPostgresTransactionSql) => Promise<unknown>) => {
    if (!sqlState.transaction) throw new Error('Missing injected transaction');
    return work(sqlState.transaction);
  }, end: async () => {} }),
}));

async function emittedInvokeRoute(functionName = 'invokeRoute') {
  const application = app('reader-emission');
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'reader-emission',
    subject: 'owner', audience: ['reader-emission'], catalogRevision: 'catalog-v1', authorityRevision: '0' }));
  const entries = pgTable('entries', { id: text('id').primaryKey() });
  const database = application.database.postgres('entries', { schema: { entries } });
  application.model(entries, { name: 'Entry', database });
  application.http('api').post('edit', '/edit', { input: type({ value: 'string' }), output: type({ value: 'string' }) },
    async ({ input }) => input).public();
  const graph = applicationGraphFor(application.composition);
  const model = graph?.nodes.find(node => node.kind === 'model');
  if (!graph || !model) throw new Error('Missing authored fixture');
  // Compiler-facing inferred transaction fixture, not a second operation DSL.
  const selected = { ...graph, nodes: graph.nodes.map(node => node.kind === 'server' ? { ...node,
    routes: node.routes.map(route => ({ ...route, functionNative: { ...route.functionNative!, transaction: {
      mode: 'write' as const, primaryModel: { nodeId: model.id }, models: [{ nodeId: model.id }],
      modelBindings: [], outbox: [], idempotency: 'http-idempotency-key' as const,
    } } })) } : node) };
  const root = await mkdtemp(join(tmpdir(), 'archimancy-receipt-read-emitted-'));
  try {
    await emitGeneratedApplicationHttpServers({ graph: selected, outDir: root,
      entrypoint: new URL('./native-http-independent-result-read.vertical.test.ts', import.meta.url).pathname, executionTarget: 'local' });
    const source = await readFile(join(root, 'api', 'http.generated.ts'), 'utf8');
    const ast = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true);
    const invoke = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === functionName);
    if (!invoke) throw new Error('Missing actual emitted invokeRoute');
    if (functionName !== 'invokeRoute') return invoke.getText(ast);
    const reject = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'rejectHttpRouteAuthorization');
    if (!reject) throw new Error('Missing actual emitted rejection helper');
    // Retain the actual emitted closed rejection body in the same injected
    // scope as invokeRoute; never substitute a handwritten authorization shim.
    return `(() => { ${reject.getText(ast)}; return (${invoke.getText(ast)}); })()`;
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function harness(source: string, retained: boolean, foreign = false, earlyRead = false, control: { readerRevokedAtLookup?: boolean; requestValue?: string; rejected?: boolean;
  roleOnly?: boolean; roleRevoked?: boolean;
  outer?: 'early' | 'caught-read' | 'altered' | 'clone' | 'caught-kernel' | 'throw-undefined' | 'caught-rejection' | 'mutate-rejection';
} = {}) {
  const application = 'reader-emission';
  const operation: ApplicationOperationDescriptor = { apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://http/api/edit', version: 'v1', name: 'edit', kind: 'http.route', input: { digest: 'sha256:input', schema: {} },
    output: { digest: 'sha256:output', schema: {} }, errors: {}, transports: [], placement: { nodeId: 'api', runtime: 'server' },
    authority: { classification: 'assigned', grantable: false, delegable: false,
      checks: ['admission', 'pre-commit', 'result-read'], defaultScope: { kind: 'all' } } };
  const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application,
    revision: 'catalog-v1', digest: 'sha256:catalog', state: 'active', operations: [operation] };
  const identity = { id: 'identity:owner', issuer: 'test', subject: 'owner', kind: 'human' as const };
  const principal: ApplicationPrincipal = { id: 'owner', kind: 'human', identity, ...(control.roleOnly ? { roles: ['member'] } : {}), authenticationMethod: 'test', audience: [application],
    catalogRevision: catalog.revision, authorityRevision: '0', trustedContextDigest: 'sha256:context', admittedAt: '2026-10-08T00:00:00Z' };
  const repository = new InMemoryApplicationAuthorityRepository();
  const authority = new ApplicationAuthorityService(repository);
  const target = { kind: 'target' as const, model: 'api', identity: { key: 'edit' } };
  const principalRequest = { application, catalog, operation, principal, target, audience: application,
    transport: 'http' as const, inputDigest: 'sha256:'+createHash('sha256').update(canonicalJsonV1String({ value: 'original' })).digest('hex'),
    trustedContextDigest: principal.trustedContextDigest, idempotencyKey: 'operation' };
  const issuedBy = { id: 'identity:authority', issuer: 'test', subject: 'authority', kind: 'service' as const };
  const writer = { apiVersion: 'archimancy.grant/v1alpha1' as const, id: 'writer', origin: 'application' as const,
    identity, issuedBy, operationIds: [operation.id], scope: { kind: 'all' as const }, catalogRevision: catalog.revision,
    authorityRevision: '0', createdAt: '2026-10-08T00:00:00Z' };
  if (control.roleOnly) {
    await repository.putPermission({ apiVersion: 'archimancy.permission/v1alpha1', id: 'permission:member', name: 'member',
      origin: 'application', catalogRevision: catalog.revision, operationIds: [operation.id], scope: { kind: 'all' },
      grantable: false, createdAt: '2026-10-08T00:00:00Z' });
    await repository.putRole({ apiVersion: 'archimancy.role/v1alpha1', id: 'role:member', name: 'member', origin: 'application',
      permissionIds: ['permission:member'], createdAt: '2026-10-08T00:00:00Z' });
  } else await repository.putGrant(writer);
  const original = await authority.authorize(principalRequest);
  if (!original.allowed) throw new Error('Missing original writer authority');
  if (!control.roleOnly) {
    await repository.putGrant({ ...writer, revokedAt: '2026-10-08T00:00:01Z' });
    await repository.putGrant({ ...writer, id: 'reader', authorizationUse: 'result-read' });
  } else if (control.roleRevoked) {
    await repository.putRole({ apiVersion: 'archimancy.role/v1alpha1', id: 'role:member', name: 'member', origin: 'application',
      permissionIds: [], createdAt: '2026-10-08T00:00:00Z' });
  }
  const originalReceipt: ApplicationAuthorizationReceipt = foreign ? { ...original.receipt,
    principal: { ...original.receipt.principal, identity: { ...identity, subject: 'foreign' } } } : original.receipt;
  const submitted = { input: { value: 'original' }, params: {}, query: {} };
  const encoded = canonicalJsonV1String(submitted);
  const queries: string[] = [];
  const transaction: ApplicationPostgresTransactionSql = { json: (value: unknown) => value, async unsafe(query: string) {
    queries.push(query);
    if (query.includes('FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope')) {
      if (control.readerRevokedAtLookup) await repository.putGrant({ ...writer, id: 'reader', authorizationUse: 'result-read', revokedAt: '2026-10-08T00:00:02Z' });
      return retained ? [{
      input: { canonicalInput: encoded, inputDigest: createHash('sha256').update(encoded).digest('hex') },
      output: { returned: true, value: { value: 'retained-original' } }, error: control.rejected ? { name: 'denied', payload: { privateResult: 'retained-original-error' } } : null, model_revision: 'original-revision',
      target_key: 'one', model_snapshot: { id: 'one', spec: { id: 'one' }, revision: 'original-revision' }, model_deleted: false,
      original_authorization_receipt: originalReceipt,
    }] : [];
    }
    if (/^(INSERT|UPDATE|DELETE)/u.test(query)) throw new Error('Lookup must not write authority/inbox/model/outbox');
    return [];
  } };
  const handler = vi.fn(async () => ({ value: 'new-write' }));
  const policy = vi.fn(async () => control.roleOnly === true);
  const modelRuntime = { name: 'Entry', tableName: 'entries', provider: 'postgres' as const, database: 'test', clusterName: 'test',
    secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE', constraints: [], indexes: [], retention: { mode: 'retain' as const } };
  const sandbox = {
    Request, Object, URL, Headers, createHash, canonicalJsonV1String, canonicalJsonV1Value,
    readBody: (request: Request) => request.text(), parseJson: JSON.parse,
    validate: (_schema: unknown, input: unknown) => input, admitApplicationIdentity: async () => ({ principal, trustedContext: {} }),
    enforceMutationRateLimit: () => {}, requestIdempotencyKey: () => 'operation', httpInvocationIdentity: () => 'operation',
    createApplicationAdmissionContextV1: (value: unknown) => value, withApplicationAdmissionExecutionV1: (value: unknown) => value,
    validateApplicationAdmissionContextV1WithoutReceipt: (value: unknown) => value,
    validateApplicationAdmissionContextV1: (value: unknown) => value, applicationAdmissionInvocationView: (value: unknown) => value,
    normalizedRequestOrigin: () => undefined, requiredEnv: () => 'unused', contextSecret: 'inert-context-secret',
    applicationRequestContextValues: () => ({}), applicationRelationalChangeScopes: () => undefined,
    contract: { application, serverName: 'api', serverId: 'api', operationCatalog: catalog }, commandRuntime: undefined,
    sql: {}, applicationPostgresModelReadClients: async () => ({}), withApplicationNativeModelReadClients, withApplicationNativeModelReadOnlyPolicy,
    withApplicationNativeModelTransactionRuntime, withApplicationNativeResultLookup, assertCommandEffectAllowed,
    directOperationScope: new AsyncLocalStorage(), runApplicationTelemetryBoundary: (_value: unknown, run: () => unknown) => run(),
    operationAuthority: {
      authorize: (request: typeof principalRequest, _transaction?: unknown) => authority.authorize({ ...principalRequest, ...request }),
      revalidate: (receipt: ApplicationAuthorizationReceipt, boundary: 'pre-commit' | 'result-read', digest: string) =>
        authority.revalidateReceipt(receipt, catalog, boundary, digest),
    },
    functionNativePostgresModelTransactionRuntime,
    HttpFailure: class extends Error { constructor(readonly status: number, code: string) { super(code); } },
  };
  sqlState.transaction = transaction;
  // Use the current realm: a new VM realm changes object-literal prototypes
  // and would exercise strict canonical JSON's cross-realm refusal instead.
  const invoke = compileFunction('return ('+source+');', Object.keys(sandbox))(...Object.values(sandbox));
  const route = { id: 'edit', inputSchema: {}, outputSchema: {}, operation, operationAliases: [], bindings: {}, authorize: policy, responseHeaders: [],
    transaction: { mode: 'write', model: modelRuntime, models: [modelRuntime], outbox: [] },
    createHandler: () => async () => {
      if (control.outer === 'early') return { value: 'plain-unissued' };
      if (control.outer === 'throw-undefined') throw undefined;
      if (earlyRead) await getApplicationNativeModelObject('Entry', 'one');
      if (control.outer === 'caught-read') {
        try { await getApplicationNativeModelObject('Entry', 'one'); } catch { /* A caught refusal is not completion. */ }
        return { value: 'plain-after-denial' };
      }
      if (control.outer === 'caught-kernel' || control.outer === 'caught-rejection' || control.outer === 'mutate-rejection') {
        try { await editApplicationNativeModelObject('Entry', 'one', async () => handler()); }
        catch (error) {
          if (control.outer === 'mutate-rejection') {
            if (!error || typeof error !== 'object') throw new Error('MISSING_SOURCE_REJECTION');
            expect(Object.isFrozen(error)).toBe(true);
            expect(Reflect.set(error, 'message', 'forged-rejection')).toBe(false);
            throw error;
          }
          return { value: 'plain-after-kernel-failure' };
        }
      }
      const value = await editApplicationNativeModelObject('Entry', 'one', async () => handler());
      if (control.outer === 'altered') return { value: 'altered-original' };
      if (control.outer === 'clone') return JSON.parse(JSON.stringify(value));
      return value;
    },
  };
  return { invoke: () => invoke(route, {}, new Request('http://test/edit', { method: 'POST', body: JSON.stringify({ value: control.requestValue ?? 'original' }) }),
    new URL('http://test/edit'), false), queries, policy, handler };
}

it('runs emitted native HTTP receipt replay after writer revocation without executing writer policy or DML', async () => {
  const source = await emittedInvokeRoute();
  const f = await harness(source, true);
  await expect(f.invoke()).resolves.toEqual({ value: 'retained-original' });
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
  expect(f.queries.some(query => /^(INSERT|UPDATE|DELETE)/u.test(query))).toBe(false);
});
it('runs emitted absent-receipt path through the post-lock writer gate and denies without new effects', async () => {
  const f = await harness(await emittedInvokeRoute(), false);
  await expect(f.invoke()).rejects.toThrow('authorization_denied');
  expect(f.policy).toHaveBeenCalledTimes(1); expect(f.handler).not.toHaveBeenCalled();
  expect(f.queries.filter(query => query.includes('FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope'))).toHaveLength(2);
  expect(f.queries.some(query => /^(INSERT|UPDATE|DELETE)/u.test(query))).toBe(false);
});
it('denies a foreign original caller before emitted route can expose the retained payload', async () => {
  const f = await harness(await emittedInvokeRoute(), true, true);
  await expect(f.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});

it('keeps actual emitted outer callback lookup-only before kernel writer admission', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, true);
  await expect(f.invoke()).rejects.toThrow('archimancy-command-lookup-only');
  expect(f.queries).toEqual([]);
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});

it('denies reader revocation before revealing whether submitted input matches retained data', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false,
    { readerRevokedAtLookup: true, requestValue: 'different', rejected: true });
  const error = await f.invoke().then(() => undefined, (cause: unknown) => cause);
  expect(error).toMatchObject({ code: 'archimancy-command-result-read-denied' });
  expect(String(error)).not.toContain('input-conflict');
  expect(String(error)).not.toContain('retained-original-error');
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});
it('returns an original durable rejection only to its currently admitted reader', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { rejected: true });
  await expect(f.invoke()).rejects.toMatchObject({ code: 'archimancy-command-rejected',
    rejection: { name: 'denied', payload: { privateResult: 'retained-original-error' } }, replayed: true });
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
  expect(f.queries.some(query => /^(INSERT|UPDATE|DELETE)/u.test(query))).toBe(false);
});
it('preserves original-input conflicts after current reader and original-owner proofs', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { requestValue: 'different' });
  await expect(f.invoke()).rejects.toThrow('archimancy-command-input-conflict');
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});

it('revalidates a reader after an absent lookup before attempting new writer policy', async () => {
  const f = await harness(await emittedInvokeRoute(), false, false, false, { readerRevokedAtLookup: true });
  await expect(f.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
  expect(f.queries.some(query => /^(INSERT|UPDATE|DELETE)/u.test(query))).toBe(false);
});

it('forbids retained reader denial consistently through the actual emitted HTTP rejection helper', async () => {
  const source = await emittedInvokeRoute('applicationAdmissionHttpRejection');
  const classify = compileFunction(`return (${source});`, ['isApplicationTaskOperationAuthorityError', 'isApplicationTaskOperationFailedError'])(() => false, () => false);
  for (const error of [Object.assign(new Error('redacted'), { code: 'archimancy-command-result-read-denied' }),
    new Error('wrapper', { cause: { code: 'archimancy-command-result-read-denied' } })]) {
    expect(classify(error)).toEqual({ error: 'forbidden', status: 403 });
  }
  expect(classify(new Error('authority unavailable'))).toBeUndefined();
});

it('does not borrow undeclared ambient parent participants for readonly writer policy', async () => {
  const get = vi.fn(async () => ({ id: 'one', spec: { privateValue: 'foreign-parent' } }));
  const foreign = { get, async query() { return { items: [] }; }, async create() { throw new Error('unused'); },
    async patch() { throw new Error('unused'); }, async delete() {} };
  await expect(withApplicationNativeModelClients({ Foreign: foreign }, () =>
    withApplicationNativeModelReadClients({}, () => withApplicationNativeModelReadOnlyPolicy(() => getApplicationNativeModelObject('Foreign', 'one')))))
    .rejects.toThrow('not available in this managed transaction');
  expect(get).not.toHaveBeenCalled();
});


it.each(['early', 'caught-read', 'throw-undefined'] as const)('rejects emitted reader outer %s without an owning completion', async outer => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { outer });
  await expect(f.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
  expect(f.queries).toEqual([]); expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});
it('rejects an altered outer value after genuine retained lookup but permits an equal JSON copy', async () => {
  const source = await emittedInvokeRoute();
  const altered = await harness(source, true, false, false, { outer: 'altered' });
  await expect(altered.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
  const clone = await harness(source, true, false, false, { outer: 'clone' });
  await expect(clone.invoke()).resolves.toEqual({ value: 'retained-original' });
  expect(altered.handler).not.toHaveBeenCalled(); expect(clone.handler).not.toHaveBeenCalled();
});
it('does not turn a caught original-owner denial or retained rejection into a fresh returned result', async () => {
  const source = await emittedInvokeRoute();
  const denied = await harness(source, true, true, false, { outer: 'caught-kernel' });
  await expect(denied.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
  const rejected = await harness(source, true, false, false, { rejected: true, outer: 'caught-rejection' });
  await expect(rejected.invoke()).rejects.toThrow('archimancy-command-result-read-denied');
});
it('preserves ordinary role-only invocation replay without manufacturing an independent reader', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { roleOnly: true });
  await expect(f.invoke()).resolves.toEqual({ value: 'retained-original' });
  expect(f.policy).toHaveBeenCalledTimes(1); expect(f.handler).not.toHaveBeenCalled();
  expect(f.queries.some(query => /^(INSERT|UPDATE|DELETE)/u.test(query))).toBe(false);
});
it('rejects revoked role-only invocation before any retained-result SQL or handler', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { roleOnly: true, roleRevoked: true });
  await expect(f.invoke()).rejects.toThrow('authorization_denied');
  expect(f.queries).toEqual([]); expect(f.handler).not.toHaveBeenCalled();
});

it('preserves an unchanged source-issued retained rejection after a caught mutation attempt', async () => {
  const f = await harness(await emittedInvokeRoute(), true, false, false, { rejected: true, outer: 'mutate-rejection' });
  await expect(f.invoke()).rejects.toMatchObject({ code: 'archimancy-command-rejected',
    rejection: { name: 'denied', payload: { privateResult: 'retained-original-error' } }, replayed: true });
  expect(f.policy).not.toHaveBeenCalled(); expect(f.handler).not.toHaveBeenCalled();
});
