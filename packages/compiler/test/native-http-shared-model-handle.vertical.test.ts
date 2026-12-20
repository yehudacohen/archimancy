// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { app, applicationGraphFor, IdentityProvider } from '../../archimancy/src/index.js';
import type { ApplicationModelCommandParticipantClient } from '../../archimancy/src/application-models.js';
import { bindApplicationNativeModelIdentity, createApplicationNativeModelHandle,
  withApplicationNativeModelClients, withApplicationNativeModelTransactionRuntime } from '../../archimancy/src/native-model-execution.js';
import { encodeNativeIdentity, type NativeIdentityContract } from '../../archimancy/src/native-model-identity.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

it('uses the actual emitted HTTP facade for tuple snapshots, insert leaf and third options', async () => {
  const application = app('emitted-native-handle');
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'emitted-native-handle',
    subject: 'owner', audience: ['emitted-native-handle'], catalogRevision: 'catalog-v1', authorityRevision: '0' }));
  const records = pgTable('emitted_handle_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('main', { schema: { records } });
  application.model(records, { name: 'Entry', database });
  application.http('api').post('echo', '/echo', { input: type({ value: 'string' }), output: type({ value: 'string' }) }, async ({ input }) => input).public();
  const graph = applicationGraphFor(application.composition), model = graph?.nodes.find(node => node.kind === 'model');
  if (!graph || !model) throw new Error('Missing authored model');
  const selected = { ...graph, nodes: graph.nodes.map(node => node.kind === 'server' ? { ...node,
    routes: node.routes.map(route => ({ ...route, functionNative: { ...route.functionNative!, transaction: {
      mode: 'write' as const, primaryModel: { nodeId: model.id }, models: [{ nodeId: model.id }],
      modelBindings: [{ identifier: 'Entry.insert', model: { nodeId: model.id }, access: 'write' as const }],
      outbox: [], idempotency: 'http-idempotency-key' as const,
    } } })) } : node) };
  const root = await mkdtemp(join(tmpdir(), 'archimancy-emitted-model-handle-'));
  try {
    await emitGeneratedApplicationHttpServers({ graph: selected, outDir: root, executionTarget: 'local',
      entrypoint: new URL('./native-http-shared-model-handle.vertical.test.ts', import.meta.url).pathname });
    const source = await readFile(join(root, 'api', 'http.generated.ts'), 'utf8');
    expect(source).toContain('modelHandle("Entry")["insert"]');
    const ast = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true);
    const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'modelHandle');
    if (!declaration) throw new Error('Missing actual emitted modelHandle');
    const modelHandle = runInNewContext('('+declaration.getText(ast)+')', { createApplicationNativeModelHandle });
    const identity: NativeIdentityContract = { property: 'tenant', column: 'tenant_id', tuple: {
      apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1', fields: [
        { property: 'tenant', column: 'tenant_id', valueType: 'text' }, { property: 'series', column: 'series_id', valueType: 'text' },
      ],
    } };
    const logical = { tenant: 'owner', series: 'one' }, encoded = encodeNativeIdentity(identity, logical);
    const row = { id: encoded, spec: { ...logical, count: 1 }, revision: 'r1' };
    const get = vi.fn(async ({ id }: { id: string }) => { expect(id).toBe(encoded);return row; });
    const create = vi.fn(async (input: Parameters<ApplicationModelCommandParticipantClient['create']>[0]) => ({ ...row, ...input, id: input.id ?? row.id }));
    const client: ApplicationModelCommandParticipantClient = { get, create, query: async () => ({ items: [row] }),
      patch: async () => row, delete: async () => {} };
    bindApplicationNativeModelIdentity(client, identity);
    const handle = modelHandle('Entry');
    await withApplicationNativeModelClients({ Entry: client }, async () => {
      expect((await handle.get(logical)).identity).toEqual(logical);
      expect((await handle.require(logical)).identity).toEqual(logical);
      expect((await handle.find({ limit: 1 }))[0].identity).toEqual(logical);
      expect((await handle.insert({ ...logical, count: 2 })).identity).toEqual(logical);
    });
    expect(create).toHaveBeenCalledExactlyOnceWith({ id: encoded, spec: { ...logical, count: 2 } });
    expect(row.id).toBe(encoded);
    const callback = vi.fn(async () => ({}));
    await expect(withApplicationNativeModelTransactionRuntime({ async edit(request) {
      expect(request.identity).toEqual(logical);expect(request.handler).toBe(callback);
      expect(request.idempotencyKey).toBe('business-operation');expect(request.protectedRecordingTime).toBe(true);
      throw new Error('emitted-forwarding-probe');
    } }, () => handle.edit(logical, callback, { idempotencyKey: 'business-operation', recordingTime: 'database' })))
      .rejects.toThrow('emitted-forwarding-probe');
    expect(callback).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});
