import { compileApplicationPublicInvocationNativeChildren } from '../src/application-public-invocation-native-children.js';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { app, applicationGraphFor, config, EventLog, IdentityProvider, type ApplicationHttpPublicInvocationOptions } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { canonicalJsonV1String, validateApplicationGraph } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { PostgresApplicationAuthorityRepository } from '@archimancy/operations';
import { expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { captureDiscoveredApplicationProfileAuthority, inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority, selectedApplicationPublicInvocationConfiguration } from '../src/application-profile-authority.js';
import { compileApplicationPublicInvocationPolicies, publishCompiledApplicationPublicInvocationPolicies } from '../src/application-public-invocation-policies.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-handler-instrumentation.js';

function intent(): ApplicationHttpPublicInvocationOptions {
  return { enabled: true, origin: config.env.url('PUBLIC_ORIGIN'), allowLoopbackHttp: false,
    maximumLifetimeMs: 500, budgets: { operation: { maximumRequests: 5, windowMs: 1000, maximumConcurrent: 1 },
      application: { maximumRequests: 10, windowMs: 1000, maximumConcurrent: 2 } },
    replay: { maximumOriginals: 10, retentionMs: 1000, maximumResultBytes: 512 } };
}
function authored(options = intent(), nativeChild: false | 'declared' | 'missing' | 'copied' | 'extra' | 'public' = false) {
  const application = app('neutral-public-policy-producer');
  const identity = IdentityProvider.fromEvidence(async () => undefined);
  // Injection resolves one semantically qualified capability.
  const Identity = IdentityProvider.named('primary');
  application.profile('local', profile => profile.provide(Identity, identity));
  application.profile('other', profile => profile.provide(Identity, identity));
  application.inject(Identity);
  const operation = nativeChild ? (() => {
    // Native model commands publish through an explicitly selected EventLog.
    application.provide(EventLog, EventLog.jetStream({ name: 'neutral-public-child-events', provision: false, servers: ['nats://events.neutral.test:4222'] }));
    const posts = pgTable('neutral_public_child', { id: text('id').primaryKey(), body: text('body').notNull() });
    const database = application.database.postgres('primary', { schema: { posts } });
    const Post = application.model(posts, { name: 'NeutralChild', database });
    const permission = application.permission('public-create', Post.create.all());
    const selected = nativeChild === 'extra' ? [permission, application.permission('unused-delete', Post.delete.all())]
      : [nativeChild === 'copied' ? { ...permission } : permission];
    if (nativeChild === 'public') Post.create.public();
    return application.http('api').postPublic('submit', '/submit', {
      input: type({ message: 'string' }), output: type({ accepted: 'boolean' }), publicInvocation: options,
      ...(nativeChild === 'missing' ? {} : { nativePermissions: selected }),
      // Compiler-equivalent captured leaf; no child/handler is executed here.
      __generatedBindings: { 'Post.create': Post.create },
    }, async function submitWithChild({ input }) {
      await Post.create({ id: input.message, body: input.message }); return { accepted: true };
    });
  })() : application.http('api').postPublic('submit', '/submit', {
    input: type({ message: 'string' }), output: type({ accepted: 'boolean' }), publicInvocation: options,
  }, function submit(_request, context) {
    // @ts-expect-error Public-purpose handlers never receive an account principal.
    void context.principal;
    return { accepted: true };
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing actual public authoring graph');
  const plan = application.implementationPlan('local');
  captureDiscoveredApplicationProfileAuthority(graph);
  const selection = applicationImplementationGraphSelection(graph, plan);
  const bindings = selection.bindings.map(binding => {
    const implementation = plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('Missing actual selected implementation');
    return { ...binding, profileDigest: plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  return { application, operation, graph, plan, selection, bindings };
}
function selected(configuration: Readonly<Record<string, string | undefined>> = { PUBLIC_ORIGIN: 'https://public.example.test' }, options = intent(),
  nativeChild: Parameters<typeof authored>[1] = false) {
  const fixture = authored(options, nativeChild);
  expect(inheritSelectedApplicationAssemblyProfileAuthority(fixture.graph, fixture.selection.graph,
    'local', ['local', 'other'], fixture.bindings, fixture.plan, configuration)).toBe(true);
  const graph = fixture.selection.graph, catalog = compileApplicationOperationCatalog(graph);
  const projection = compileApplicationPublicInvocationPolicies(graph, catalog);
  if (!projection) throw new Error('Missing canonical policy projection');
  return { ...fixture, graph, catalog, projection };
}

it('retains the real typed declaration through HTTP replay, graph lowering and catalog derivation without inventing a principal', () => {
  const owned = selected();
  const server = owned.graph.nodes.find(node => node.kind === 'server');
  if (server?.kind !== 'server') throw new Error('Missing server');
  expect(server.routes[0]?.functionNative).toMatchObject({ publicInvocation: { operationId: owned.operation.operation.id },
    requestBoundary: { principal: 'public-invocation' } });
  expect(owned.catalog.operations.find(value => value.id === owned.operation.operation.id)).toMatchObject({
    kind: 'http.route', version: 'v1', authority: { classification: 'public', checks: ['admission', 'execution', 'pre-commit'] } });
  expect(owned.projection.policySet.policies[0]).toMatchObject({ application: owned.graph.metadata.name,
    operationId: owned.operation.operation.id, operationVersion: 'v1', origin: 'https://public.example.test',
    catalogRevision: owned.catalog.revision, catalogDigest: owned.catalog.digest,
    effects: 'same-authority-transaction', credentialHandling: 'validate-recognized-then-public-purpose' });
  expect(owned.catalog.state).toBe('proposed');
  expect(validateApplicationGraph(owned.graph).filter(value => value.message.includes('public invocation'))).toEqual([]);
});

it('requires genuine profile/configuration before policy projection; a graph copy or caller catalog cannot supply it', () => {
  const fixture = authored();
  expect(() => compileApplicationPublicInvocationPolicies(fixture.selection.graph, compileApplicationOperationCatalog(fixture.selection.graph))).toThrow('COMPILED_BINDING_REQUIRED');
  const owned = selected();
  expect(() => compileApplicationPublicInvocationPolicies(structuredClone(owned.graph), owned.catalog)).toThrow('COMPILED_BINDING_REQUIRED');
  expect(() => compileApplicationPublicInvocationPolicies(owned.graph, { ...owned.catalog, digest: `sha256:${'f'.repeat(64)}` })).toThrow('COMPILED_BINDING_REQUIRED');
  expect(() => compileApplicationPublicInvocationPolicies(owned.graph, { ...owned.catalog, operations: [] })).toThrow('COMPILED_BINDING_REQUIRED');
});

it.each([undefined, {}, { PUBLIC_ORIGIN: 'http://public.example.test' }, { PUBLIC_ORIGIN: 'https://public.example.test/path' },
  { PUBLIC_ORIGIN: 'https://user:password@public.example.test' }, { PUBLIC_ORIGIN: 'https://public.example.test#fragment' }])(
  'refuses absent/unsafe selected origin without an ambient or request fallback: %j', configuration => {
    const fixture = authored();
    expect(() => inheritSelectedApplicationAssemblyProfileAuthority(fixture.graph, fixture.selection.graph,
      'local', ['local'], fixture.bindings, fixture.plan, configuration)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
    expect(selectedApplicationPublicInvocationConfiguration(fixture.selection.graph)).toBeUndefined();
  });

it('does not invoke a configuration getter or inherit a caller prototype value', () => {
  let reads = 0;
  const getter = Object.defineProperty({}, 'PUBLIC_ORIGIN', { get() { reads++; return 'https://public.example.test'; } });
  for (const configuration of [getter, Object.create({ PUBLIC_ORIGIN: 'https://public.example.test' })]) {
    const fixture = authored();
    expect(() => inheritSelectedApplicationAssemblyProfileAuthority(fixture.graph, fixture.selection.graph,
      'local', ['local'], fixture.bindings, fixture.plan, configuration)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  }
  expect(reads).toBe(0);
});

it('snapshots only declared origin values and makes a changed selected origin produce a different policy identity', () => {
  const configuration = { PUBLIC_ORIGIN: 'https://first.example.test', PRIVATE_UNUSED: 'never-projected' };
  const first = selected(configuration);
  configuration.PUBLIC_ORIGIN = 'https://second.example.test';
  expect(compileApplicationPublicInvocationPolicies(first.graph, first.catalog)?.projectionDigest).toBe(first.projection.projectionDigest);
  const second = selected(configuration);
  expect(second.projection.configurationDigest).not.toBe(first.projection.configurationDigest);
  expect(second.projection.policySet.policies[0]?.policyRevision).not.toBe(first.projection.policySet.policies[0]?.policyRevision);
  expect(canonicalJsonV1String(first.projection)).not.toContain('never-projected');
});

it('permits explicitly selected loopback HTTP only and binds its canonical port', () => {
  const options = intent();
  const loopback = { ...options, allowLoopbackHttp: true, origin: { ...options.origin, urlProtocols: ['https:', 'http:'] as const } };
  expect(selected({ PUBLIC_ORIGIN: 'http://localhost:3456' }, loopback).projection.policySet.policies[0]?.origin).toBe('http://localhost:3456');
  expect(() => selected({ PUBLIC_ORIGIN: 'http://external.example.test' }, loopback)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
});

it('refuses a changed declaration carried through a legitimate projection rather than reusing a stale origin binding', () => {
  const owned = selected();
  const changed = { ...owned.graph, nodes: owned.graph.nodes.map(node => node.kind !== 'server' ? node : {
    ...node, routes: node.routes.map(route => !route.functionNative?.publicInvocation ? route : { ...route,
      functionNative: { ...route.functionNative, publicInvocation: { ...route.functionNative.publicInvocation, maximumLifetimeMs: 250 } } }),
  }) };
  expect(inheritApplicationProfileAuthority(owned.graph, changed)).toBe(true);
  expect(() => compileApplicationPublicInvocationPolicies(changed, compileApplicationOperationCatalog(changed))).toThrow('COMPILED_BINDING_REQUIRED');
});

it('refuses serialized/copied policy provenance before reaching any SQL driver', async () => {
  const owned = selected(); let starts = 0;
  const repository = new PostgresApplicationAuthorityRepository({ async unsafe() { throw new Error('UNEXPECTED_SQL'); },
    async begin(_work) { starts++; throw new Error('UNEXPECTED_SQL'); } }, owned.graph.metadata.name);
  await expect(publishCompiledApplicationPublicInvocationPolicies(owned.graph, { ...owned.projection }, repository)).rejects.toThrow('COMPILED_BINDING_REQUIRED');
  await expect(publishCompiledApplicationPublicInvocationPolicies(structuredClone(owned.graph), owned.projection, repository)).rejects.toThrow('COMPILED_BINDING_REQUIRED');
  expect(starts).toBe(0);
});

it('continues to refuse public runtime emission before creating outputs or invoking an identity-required worker', async () => {
  const owned = selected();
  await expect(emitGeneratedApplicationHttpServers({ graph: owned.graph, outDir: '/not-created-public-policy-output', entrypoint: '/neutral/app.ts' }))
    .rejects.toThrow('HTTP_PUBLIC_INVOCATION_EXECUTION_UNSUPPORTED');
});

it('instruments the real postPublic callback through the same typed HTTP registrar, without treating unrelated methods as framework handlers', () => {
  const source = `import { app } from '@archimancy/archimancy'; const application = app('neutral'); const api = application.http('api');
    api.postPublic('submit', '/submit', { input: schema, output: schema, publicInvocation: intent }, async ({ input }) => ({ accepted: input.ok }));`;
  const instrumented = instrumentApplicationCallbackRegistrations(source, '/neutral/public.ts');
  expect(instrumented).toContain('registrar: "app.http.postPublic"');
  expect(instrumented).toContain('property: "handler"');
  expect(instrumentApplicationCallbackRegistrations('const api = unrelated(); api.postPublic("x", "/x", {}, async () => ({}));', '/neutral/unrelated.ts'))
    .not.toContain('app.http.postPublic');
});


it('keeps existing typed POST separate and rejects public declarations with unbounded budgets or authenticated callbacks', () => {
  const application = app('neutral-public-policy-invalid'), api = application.http('api');
  const schemas = { input: type({}), output: type({ accepted: 'boolean' }) };
  expect(() => api.post('wrong', '/wrong', { ...schemas, ...{ publicInvocation: intent() } }, () => ({ accepted: true })))
    .toThrow('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
  expect(() => api.postPublic('budget', '/budget', { ...schemas, publicInvocation: { ...intent(), maximumLifetimeMs: 60_001 } }, () => ({ accepted: true })))
    .toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  expect(() => api.postPublic('authorize', '/authorize', { ...schemas, publicInvocation: intent(),
    // @ts-expect-error Public-purpose intent never accepts a v1 principal authorization callback.
    authorize: () => true }, () => ({ accepted: true }))).toThrow('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
});

it('does not mint selected public configuration from an installation variant or an absent authored plan', () => {
  const fixture = authored();
  expect(() => inheritSelectedApplicationAssemblyProfileAuthority(fixture.graph, fixture.selection.graph,
    'local', ['local'], fixture.bindings, undefined, { PUBLIC_ORIGIN: 'https://public.example.test' }))
    .toThrow('SELECTED_CONFIGURATION_REQUIRED');
});

it('rechecks the actual selected provider binding before using an inherited origin snapshot', () => {
  const owned = selected();
  const changed = { ...owned.graph, nodes: owned.graph.nodes.map(node => node.kind === 'provider'
    && node.config?.assemblyBinding ? { ...node, config: { ...node.config, selectedCallbackRuntimeDigest: `sha256:${'f'.repeat(64)}` } } : node) };
  expect(inheritApplicationProfileAuthority(owned.graph, changed)).toBe(true);
  expect(() => compileApplicationPublicInvocationPolicies(changed, compileApplicationOperationCatalog(changed))).toThrow('callback runtime digest');
});

it('carries actual typed native permission intent through replay/selected projection into exact captured child policy', () => {
  const owned = selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'declared');
  const policy = owned.projection.policySet.policies[0], child = policy?.nativeChildren?.[0];
  const manifest = owned.graph.nodes.find(node => node.kind === 'authorityManifest');
  if (manifest?.kind !== 'authorityManifest' || !child) throw new Error('Missing actual native child policy');
  expect(child.operationId).toBe('archimancy://models/NeutralChild/operations/create');
  expect(child.authorityManifestRevision).toBe(manifest.manifest.revision);
  expect(child.permission).toEqual(manifest.manifest.permissions.find(value => value.id === child.permission.id));
  expect(owned.catalog.operations.find(value => value.id === child.operationId)).toMatchObject({
    version: child.operationVersion, kind: 'model.create', authority: { classification: 'assigned' } });
  expect(policy).not.toHaveProperty('nativePermissionIds'); expect(child).not.toHaveProperty('principal');
  expect(manifest.manifest.roles).toEqual([]); expect(manifest.manifest.grants).toEqual([]);
});
it.each(['missing', 'extra'] as const)('rejects %s child-purpose intent despite an actual captured dependency', mode => {
  expect(() => selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), mode)).toThrow('NATIVE_CHILD_POLICY_REQUIRED');
});
it('rejects a public child operation already while authoring its assigned permission', () => {
  expect(() => selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'public')).toThrow('is public and cannot also be assigned');
});
it('rejects a copied permission object rather than accepting its serialized declarations as authoring provenance', () => {
  expect(() => authored(intent(), 'copied')).toThrow('HTTP_PUBLIC_INVOCATION_NATIVE_PERMISSION_REQUIRED');
});
it('keeps an explicitly declared native child nonexecutable at the public HTTP runtime boundary', async () => {
  const owned = selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'declared');
  await expect(emitGeneratedApplicationHttpServers({ graph: owned.graph, outDir: '/not-created-public-native-child-output', entrypoint: '/neutral/app.ts' }))
    .rejects.toThrow('HTTP_PUBLIC_INVOCATION_EXECUTION_UNSUPPORTED');
});

it('refuses extra root authority families or raw native edit metadata rather than granting from explicit child IDs alone', () => {
  const owned = selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'declared');
  const model = owned.graph.nodes.find(node => node.kind === 'model');
  if (!model) throw new Error('Missing actual child model');
  const cases = [
    { queryBindings: [{ identifier: 'privateRead', query: { nodeId: 'query.private' } }] },
    { objectBindings: [{ identifier: 'privateObject', store: { nodeId: 'object.private' } }] },
    { transaction: { mode: 'write' as const, primaryModel: { nodeId: model.id }, models: [{ nodeId: model.id }],
      modelBindings: [], outbox: [], idempotency: 'http-idempotency-key' as const } },
  ];
  for (const change of cases) {
    const graph = { ...owned.graph, nodes: owned.graph.nodes.map(node => node.kind !== 'server' ? node : {
      ...node, routes: node.routes.map(route => !route.functionNative ? route : { ...route, functionNative: { ...route.functionNative, ...change } }),
    }) };
    expect(() => compileApplicationPublicInvocationNativeChildren(graph, owned.catalog, owned.operation.operation.id)).toThrow('NATIVE_CHILD_POLICY_REQUIRED');
  }
});
it('refuses unproved extra model/read/effect dependencies in the captured child handler', () => {
  const owned = selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'declared');
  const graph = { ...owned.graph, nodes: owned.graph.nodes.map(node => node.kind !== 'commandHandler' ? node : {
    ...node, transaction: { ...node.transaction, models: [...node.transaction.models, { nodeId: 'model.private-other-authority' }] },
  }) };
  expect(() => compileApplicationPublicInvocationNativeChildren(graph, owned.catalog, owned.operation.operation.id)).toThrow('NATIVE_CHILD_POLICY_REQUIRED');
});
it('refuses a nontransactional concrete child provider despite matching dependency and permission IDs', () => {
  const owned = selected({ PUBLIC_ORIGIN: 'https://public.example.test' }, intent(), 'declared');
  // Pure structural mutation of a real authored closure; no selected binding
  // grant, actual SQL or cross-store execution is inferred.
  const server = owned.graph.nodes.find(node => node.kind === 'server');
  const binding = server?.kind === 'server' ? server.routes[0]?.functionNative?.operationBindings?.[0] : undefined;
  const handler = owned.graph.nodes.find(node => node.id === binding?.handler.nodeId);
  const model = handler?.kind === 'commandHandler' ? owned.graph.nodes.find(node => node.id === handler.model.nodeId) : undefined;
  if (!binding || handler?.kind !== 'commandHandler' || model?.kind !== 'model') throw new Error('Missing actual native child closure');
  // This first single-child fixture cannot demonstrate two-store admission.
  // Assert concrete nontransactional authority is also refused without any SQL.
  const graph = { ...owned.graph, nodes: owned.graph.nodes.map(node => node.id !== model.id || node.kind !== 'model' ? node : {
    ...node, database: { interface: 'AnalyticalDatabase' as const, nodeId: node.database.nodeId },
  }) };
  expect(() => compileApplicationPublicInvocationNativeChildren(graph, owned.catalog, owned.operation.operation.id)).toThrow('NATIVE_CHILD_POLICY_REQUIRED');
});

function nativePair(twoStores: boolean) {
  const application = app('neutral-public-native-pair');
  const first = pgTable('neutral_public_first', { id: text('id').primaryKey() });
  const second = pgTable('neutral_public_second', { id: text('id').primaryKey() });
  const database = application.database.postgres('primary', { schema: { first, second } });
  const other = twoStores ? application.database.postgres('secondary', { schema: { second } }) : database;
  const First = application.model(first, { name: 'First', database });
  const Second = application.model(second, { name: 'Second', database: other });
  const permissions = [application.permission('first-create', First.create.all()), application.permission('second-create', Second.create.all())];
  const operation = application.http('api').postPublic('submit', '/submit', {
    input: type({ message: 'string' }), output: type({ accepted: 'boolean' }), publicInvocation: intent(), nativePermissions: permissions,
    __generatedBindings: { 'First.create': First.create, 'Second.create': Second.create },
  }, async function twoChildren({ input }) {
    await First.create({ id: input.message }); await Second.create({ id: input.message }); return { accepted: true };
  });
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing pair authoring graph');
  return { graph, operation, catalog: compileApplicationOperationCatalog(graph) };
}
it('projects both explicitly selected children on one actual provider and refuses the same authored pair on two providers', () => {
  const same = nativePair(false);
  expect(compileApplicationPublicInvocationNativeChildren(same.graph, same.catalog, same.operation.operation.id)).toHaveLength(2);
  const split = nativePair(true);
  expect(() => compileApplicationPublicInvocationNativeChildren(split.graph, split.catalog, split.operation.operation.id)).toThrow('NATIVE_CHILD_POLICY_REQUIRED');
  // These are actual authored graphs and pure projections, NOT issued profile,
  // same live SQL, native execution, multi-store rollback or runtime grants.
});
