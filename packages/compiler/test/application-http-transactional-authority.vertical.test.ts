import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { ApplicationFunctionNativeTransactionContract, ApplicationGraph, ApplicationModelNode, ApplicationProviderNode } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { applicationModelsShareAuthorityTransaction, applicationGraphWithRuntimeAuthorityDependencies, applicationHttpDatabaseModels } from '../src/application-runtime-authority-dependencies.js';

const entrypoint = new URL('./application-http-transactional-authority.vertical.test.ts', import.meta.url).pathname;
type RuntimeModel = ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
function runtimeModels(graph: ApplicationGraph): readonly RuntimeModel[] {
  return graph.nodes.filter((node): node is RuntimeModel => node.kind === 'model' && node.runtime !== undefined);
}

function fixture(twoStores: boolean): ApplicationGraph {
  const application = app('authority-selection', { namespace: 'authority-selection' });
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'authority-selection', subject: 'reader', audience: ['authority-selection'],
    catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
  }));
  const primaryTable = pgTable('authority_primary', { id: text('id').primaryKey() });
  const primary = application.database.postgres('primary', { schema: { primaryTable } });
  application.model(primaryTable, { name: 'Primary', database: primary });
  if (twoStores) {
    const secondaryTable = pgTable('authority_secondary', { id: text('id').primaryKey() });
    const secondary = application.database.postgres('secondary', { schema: { secondaryTable } });
    application.model(secondaryTable, { name: 'Secondary', database: secondary });
  }
  application.http('read').post('echo', '/echo', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, async ({ input }) => input).public();
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing application graph');
  const cloned = structuredClone(graph);
  if (!twoStores) return cloned;
  // Two independently bound provider identities, not two models sharing the
  // default unqualified provider. Preserve the ordinary authoring runtime data.
  const models = runtimeModels(cloned);
  const second = models[1];
  const provider = cloned.nodes.find(node => node.kind === 'provider'
    && node.id === second?.database.nodeId);
  if (!second || !provider || provider.kind !== 'provider') throw new Error('Missing physical binding');
  const secondaryId = `${provider.id}.secondary`;
  return { ...cloned,
    nodes: [...cloned.nodes.map(node => node.id === second.id && node.kind === 'model'
      ? { ...node, database: { ...node.database, nodeId: secondaryId } } : node), { ...provider, id: secondaryId }],
    providerRequirements: cloned.providerRequirements.map(requirement => requirement.consumer.nodeId === second.id
      && requirement.interface === 'TransactionalDatabase'
      ? { ...requirement, provider: { interface: requirement.interface, nodeId: secondaryId } } : requirement),
  };
}

// typecast-boundary: Test-only graph fixture injects a concrete identity binding into serialized provider JSON.
function bindIdentity(graph: ApplicationGraph, providerId: string): ApplicationGraph {
  return { ...graph, nodes: graph.nodes.map(node => {
    if (node.kind !== 'provider' || node.interface !== 'IdentityProvider') return node;
    return { ...node, config: { ...node.config, identityRuntime: {
      databaseProvider: { interface: 'TransactionalDatabase', nodeId: providerId },
    } } } as ApplicationProviderNode;
  }) };
}

function withRouteModel(graph: ApplicationGraph, modelId: string, mode: 'read' | 'write' = 'read'): ApplicationGraph {
  const transaction: ApplicationFunctionNativeTransactionContract = {
    mode, primaryModel: { nodeId: modelId }, models: [{ nodeId: modelId }],
    modelBindings: [], outbox: [], idempotency: 'http-idempotency-key',
  };
  return { ...graph, nodes: graph.nodes.map(node => node.kind === 'server'
    ? { ...node, routes: node.routes.map(route => route.functionNative
      ? { ...route, functionNative: { ...route.functionNative, transaction } } : route) }
    : node) };
}

async function compile(graph: ApplicationGraph): Promise<{
  readonly source: string;
  readonly consumers: readonly string[];
  readonly resources: string;
}> {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-authority-selection-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, outDir, entrypoint, executionTarget: 'local' });
    return {
      source: await readFile(join(outDir, 'read', 'http.generated.ts'), 'utf8'),
      consumers: artifacts[0]?.databaseConsumerNodeIds ?? [],
      resources: JSON.stringify(artifacts[0]?.resources ?? []),
    };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

it('uses the identity-bound store for a model-free HTTP route with two physical PostgreSQL bindings', async () => {
  const graph = fixture(true);
  const models = runtimeModels(graph);
  const first = models[0];
  const second = models[1];
  if (!first?.runtime || !second?.runtime) throw new Error('Expected two runtime models');
  expect(first.database.nodeId).not.toBe(second.database.nodeId);
  expect(first.runtime.connectionEnvName).not.toBe(second.runtime.connectionEnvName);
  expect(first.runtime.secretName).not.toBe(second.runtime.secretName);
  const canonical: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.id === first.id
    && node.kind === 'model' && node.runtime
    ? { ...node, runtime: { ...node.runtime, authorityName: 'application' } } : node) };
  // An explicit identity provider wins even when another store bears the
  // conventional canonical name; authorization cannot silently change stores.
  const bound = bindIdentity(canonical, second.database.nodeId);
  const server = bound.nodes.find(node => node.kind === 'server');
  if (server?.kind !== 'server') throw new Error('Expected typed server');
  expect(applicationHttpDatabaseModels(bound, server).map(model => model.id)).toEqual([second.id]);
  const planned = applicationGraphWithRuntimeAuthorityDependencies(bound);
  expect(planned.edges).toContainEqual({ from: { nodeId: server.id }, relationship: 'dependsOn',
    to: { nodeId: second.database.nodeId } });
  expect(planned.edges).not.toContainEqual({ from: { nodeId: server.id }, relationship: 'dependsOn',
    to: { nodeId: first.database.nodeId } });
  const artifact = await compile(bound);
  expect(artifact.consumers).toEqual([second.id]);
  expect(artifact.source).toContain('GENERATED_JSON_DIGEST_MISMATCH');
  expect(artifact.source).not.toContain('operationCatalog:{"apiVersion"');
  expect(artifact.source).toContain(`requiredEnv(${JSON.stringify(second.runtime.connectionEnvName)})`);
  expect(artifact.source).not.toContain(`requiredEnv(${JSON.stringify(first.runtime.connectionEnvName)})`);
});

it('preserves the one-store model-free HTTP fallback', async () => {
  const graph = fixture(false);
  const model = graph.nodes.find(node => node.kind === 'model');
  if (!model?.runtime) throw new Error('Expected runtime model');
  const artifact = await compile(graph);
  expect(artifact.consumers).toEqual([model.id]);
  expect(artifact.source).toContain('withinAuthorityTransaction: (transaction, work) => operationAuthority.withinTransaction(transaction, work)');
  expect(artifact.source).toContain('authorization.transaction,');
  expect(artifact.source).toContain(`requiredEnv(${JSON.stringify(model.runtime.connectionEnvName)})`);
});

it('uses the unique canonical application authority when a second physical store is present', async () => {
  const graph = fixture(true);
  const first = runtimeModels(graph)[0];
  if (!first) throw new Error('Expected primary runtime model');
  const canonical: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.id === first.id
    && node.kind === 'model' && node.runtime
    ? { ...node, runtime: { ...node.runtime, authorityName: 'application' } } : node) };
  const artifact = await compile(canonical);
  expect(artifact.consumers).toEqual([first.id]);
  expect(artifact.source).toContain(`requiredEnv(${JSON.stringify(first.runtime.connectionEnvName)})`);
});

it('fails closed for ambiguous and missing identity authority rather than choosing graph order', async () => {
  const graph = fixture(true);
  await expect(compile(graph)).rejects.toThrow(/requires one transactional authority database; resolved 2/);
  await expect(compile(bindIdentity(graph, 'provider.nonexistent'))).rejects.toThrow(/(?:identity authority binding .* resolves 0 runtime database environments|requires one transactional authority database; resolved 0)/);
});

it('does not promote a route model effect to receipt authority when two stores have no semantic selection', async () => {
  const graph = fixture(true);
  expect(runtimeModels(graph)).toHaveLength(2);
  for (const model of runtimeModels(graph)) {
    const routed = withRouteModel(graph, model.id);
    const server = routed.nodes.find(node => node.kind === 'server');
    if (server?.kind !== 'server') throw new Error('Expected typed server');
    expect(() => applicationHttpDatabaseModels(routed, server)).toThrow(/requires one transactional authority database; resolved 2/);
    expect(() => applicationGraphWithRuntimeAuthorityDependencies(routed)).toThrow(/requires one transactional authority database; resolved 2/);
    await expect(compile(routed)).rejects.toThrow(/requires one transactional authority database; resolved 2/);
  }
});

it('keeps a route model effect separate from the explicitly bound receipt authority', async () => {
  const graph = fixture(true);
  const [first, second] = runtimeModels(graph);
  if (!first || !second) throw new Error('Expected two runtime models');
  const routed = withRouteModel(bindIdentity(graph, first.database.nodeId), second.id);
  const server = routed.nodes.find(node => node.kind === 'server');
  if (server?.kind !== 'server') throw new Error('Expected typed server');
  expect(applicationHttpDatabaseModels(routed, server).map(model => model.id)).toEqual([second.id, first.id]);
  const planned = applicationGraphWithRuntimeAuthorityDependencies(routed);
  for (const providerId of [first.database.nodeId, second.database.nodeId]) {
    expect(planned.edges).toContainEqual({ from: { nodeId: server.id }, relationship: 'dependsOn', to: { nodeId: providerId } });
  }
  const artifact = await compile(routed);
  expect(artifact.consumers).toEqual([first.id, second.id].sort());
  expect(artifact.source).toContain(`const authorityDatabaseUrl = requiredEnv(${JSON.stringify(first.runtime.connectionEnvName)});`);
  expect(artifact.source).not.toContain(`const authorityDatabaseUrl = requiredEnv(${JSON.stringify(second.runtime.connectionEnvName)});`);
  for (const runtime of [first.runtime, second.runtime]) {
    expect(artifact.resources).toContain(`"name":"${runtime.connectionEnvName}"`);
    expect(artifact.resources).toContain(`"name":"${runtime.secretName}"`);
  }
});

it('keeps a route model effect separate from the unique canonical receipt authority', async () => {
  const graph = fixture(true);
  const [first, second] = runtimeModels(graph);
  if (!first || !second) throw new Error('Expected two runtime models');
  const canonical: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.id === first.id
    && node.kind === 'model' && node.runtime
    ? { ...node, runtime: { ...node.runtime, authorityName: 'application' } } : node) };
  const routed = withRouteModel(canonical, second.id);
  const server = routed.nodes.find(node => node.kind === 'server');
  if (server?.kind !== 'server') throw new Error('Expected typed server');
  expect(applicationHttpDatabaseModels(routed, server).map(model => model.id)).toEqual([second.id, first.id]);
  const artifact = await compile(routed);
  expect(artifact.consumers).toEqual([first.id, second.id].sort());
  expect(artifact.source).toContain(`const authorityDatabaseUrl = requiredEnv(${JSON.stringify(first.runtime.connectionEnvName)});`);
  expect(artifact.source).not.toContain(`const authorityDatabaseUrl = requiredEnv(${JSON.stringify(second.runtime.connectionEnvName)});`);
});

it('requires the same selected provider and exact connection identity for early authority scoping', () => {
  const graph = fixture(false);
  const primary = runtimeModels(graph)[0];
  if (!primary) throw new Error('Expected runtime model');
  expect(applicationModelsShareAuthorityTransaction(graph, primary, { ...primary, id: 'model.other' })).toBe(true);
  expect(applicationModelsShareAuthorityTransaction(graph, primary, { ...primary, database: { ...primary.database, nodeId: 'provider.foreign' } })).toBe(false);
  for (const runtime of [
    { ...primary.runtime, providerNodeId: 'foreign' }, { ...primary.runtime, database: 'foreign' },
    { ...primary.runtime, authorityName: 'foreign' }, { ...primary.runtime, connectionEnvName: 'FOREIGN_DB' },
  ]) expect(applicationModelsShareAuthorityTransaction(graph, primary, { ...primary, runtime })).toBe(false);
  // Physical Secret coordinates belong to the legacy connection variant, not
  // to the provider-only discriminant that intentionally forbids them.
  const legacyRuntime: RuntimeModel['runtime'] = { ...primary.runtime, connectionKind: 'kubernetes-secret',
    clusterName: 'neutral-cluster', secretName: 'neutral-secret', secretKey: 'uri', secretNamespace: 'neutral-namespace' };
  const legacy: RuntimeModel = { ...primary, runtime: legacyRuntime };
  expect(applicationModelsShareAuthorityTransaction(graph, legacy, { ...legacy, id: 'model.other' })).toBe(true);
  for (const runtime of [
    { ...legacyRuntime, clusterName: 'foreign' }, { ...legacyRuntime, secretName: 'foreign' },
    { ...legacyRuntime, secretKey: 'foreign' }, { ...legacyRuntime, secretNamespace: 'foreign' },
  ]) expect(applicationModelsShareAuthorityTransaction(graph, legacy, { ...legacy, runtime })).toBe(false);
  const { runtime: _runtime, ...missingRuntime } = primary;
  expect(applicationModelsShareAuthorityTransaction(graph, primary, missingRuntime)).toBe(false);
});

it('emits early scope only for the selected same-store native write, retaining foreign receipt authority separately', async () => {
  const one = fixture(false), primary = runtimeModels(one)[0];
  if (!primary) throw new Error('Expected primary model');
  const same = await compile(withRouteModel(one, primary.id, 'write'));
  expect(same.source).toContain('"authorityTransactionScope":true');
  const two = fixture(true), [authority, foreign] = runtimeModels(two);
  if (!authority || !foreign) throw new Error('Expected two selected stores');
  const separate = await compile(withRouteModel(bindIdentity(two, authority.database.nodeId), foreign.id, 'write'));
  expect(separate.source).toContain('"authorityTransactionScope":false');
  expect(separate.source).not.toContain('"authorityTransactionScope":true');
  expect(separate.source).toContain('authorization.transaction,');
});

// A neutral graph DATA fixture only: no provider activation, real credentials, SQL or
// runtime authority. Physical connection identity and authority namespace differ.
it('rejects conflicting cluster or database identities behind one environment in either graph order', () => {
  const base=fixture(false),original=runtimeModels(base)[0];
  if(!original)throw new Error('Expected primary runtime model');
  const runtime: RuntimeModel['runtime']={...original.runtime,connectionKind:'kubernetes-secret',
    clusterName:'neutral-cluster',secretName:'neutral-secret',secretKey:'uri',secretNamespace:'neutral-namespace',authorityName:'application'};
  const primary:RuntimeModel={...original,runtime};
  const sibling:RuntimeModel={...primary,id:primary.id+'.sibling',runtime:{...runtime,name:'Sibling',tableName:'neutral_sibling'}};
  const server=base.nodes.find(node=>node.kind==='server');
  if(server?.kind!=='server')throw new Error('Expected typed server');
  for(const changed of [{...sibling,runtime:{...runtime,database:'different-database'}},
    {...sibling,runtime:{...runtime,clusterName:'different-cluster'}}]){
    for(const pair of [[primary,changed],[changed,primary]]){
      const graph:ApplicationGraph={...base,nodes:[...base.nodes.filter(node=>node.id!==original.id),...pair]};
      expect(()=>applicationHttpDatabaseModels(graph,server)).toThrow('conflicting connection identities');
      expect(()=>applicationGraphWithRuntimeAuthorityDependencies(graph)).toThrow('conflicting connection identities');
    }
  }
});

it('keeps one physical connection compatible across model tables and logical authority namespaces', () => {
  const base=fixture(false),primary=runtimeModels(base)[0];
  if(!primary)throw new Error('Expected primary runtime model');
  const sibling:RuntimeModel={...primary,id:primary.id+'.sibling',runtime:{...primary.runtime,
    name:'Sibling',tableName:'neutral_sibling',authorityName:'different-logical-authority'}};
  const graph:ApplicationGraph={...base,nodes:[...base.nodes.filter(node=>node.id!==primary.id),primary,sibling]};
  expect(()=>applicationGraphWithRuntimeAuthorityDependencies(graph)).not.toThrow();
  expect(applicationModelsShareAuthorityTransaction(graph, primary,sibling)).toBe(false);
});
