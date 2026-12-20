// typecast-file-boundary: tests inspect heterogeneous generated Kubernetes
// resources after discriminating their runtime metadata and graph kinds.
import {
  app,
  applicationGraphFor,
  IdentityProvider,
  ObjectStorage,
  WorkflowEngine,
  workflow,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { bindApplicationCallableDependencies } from '@archimancy/archimancy/provider-extension-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

describe('function-native HTTP authoring', () => {
  it('binds a custom native view POST to the same query and refuses mutations, copies and foreign same-id queries', () => {
    const make = () => {
      const application = app('neutral-read-post');
      const table = pgTable('entries', { id: text('id').primaryKey() });
      const database = application.database.postgres('entries', { schema: { table } });
      const Entry = application.model(table, { name: 'Entry', database });
      const Read = Entry.view({ input: type({ id: 'string' }), output: type({ found: 'boolean' }), database,
        authorize: ({ principal }) => principal.id === 'reader', budgets: { timeoutMs: 250, maxRows: 2, maxResultBytes: 512 },
      }, function readEntry(_input) { return { found: true }; });
      return { application, Entry, Read };
    };
    const { application, Entry, Read } = make(), http = application.http('entries');
    expect(http.postQuery('read', '/entries/read', Read)).toBe(Read);
    const graph = applicationGraphFor(application.composition), query = graph?.nodes.find(node => node.kind === 'query');
    expect(query).toMatchObject({ modelOperation: { kind: 'view' }, httpReads: [{ server: 'entries', name: 'read', path: '/entries/read', method: 'POST' }],
      budgets: { timeoutMs: 250, maxRows: 2, maxResultBytes: 512 }, authority: { classification: 'application-policy' } });
    expect(query).not.toHaveProperty('selection'); expect(graph?.nodes.some(node => node.kind === 'server')).toBe(false);
    expect(() => http.postQuery('dynamic', '/entries/:id', Read)).toThrow(/literal absolute path/);
    expect(() => {
      // @ts-expect-error A mutation is not a query.
      http.postQuery('mutation', '/entries/write', Entry.create);
    }).toThrow(/native query or view/);
    expect(() => {
      // @ts-expect-error A structural copy is not the genuine callable operation.
      http.postQuery('copy', '/entries/copy', { ...Read });
    }).toThrow(/native query or view/);
    const foreign = make();
    foreign.application.http('foreign').postQuery('foreign-read', '/foreign', Read);
    expect(() => applicationGraphFor(foreign.application.composition)).toThrow(/query owned by this application/);
  });

  it('binds native GET reads to the original query authority without a new HTTP operation', () => {
    const application = app('query-read');
    const table = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
    const database = application.database.postgres('entries', { schema: { table } });
    const Entry = application.model(table, { name: 'Entry', database });
    const Read = Entry.query({
      input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
      authorize: ({ principal }) => principal.id === 'reader',
      budgets: { maxRows: 1 },
    }, function entryById(input, context) { return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc()); });
    const http = application.http('entries');
    expect(http.get('read', '/entries', Read)).toBe(Read);
    const graph = applicationGraphFor(application.composition);
    const query = graph?.nodes.find(node => node.kind === 'query');
    expect(query).toMatchObject({ httpReads: [{ server: 'entries', name: 'read', path: '/entries' }], authority: { classification: 'application-policy' } });
    expect(graph?.nodes.some(node => node.kind === 'server')).toBe(false);
    expect(() => http.get('dynamic', '/entries/:id', Read)).toThrow(/literal absolute path/);
    expect(() => {
      // @ts-expect-error A mutation operation is not a query operation.
      http.get('write', '/write', Entry.create);
    }).toThrow(/native selection query/);
  });

  it('retains native query dependencies reached through a typed HTTP handler', () => {
    const application = app('http-query-capture');
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'http-query-capture', subject: 'reader', audience: ['http-query-capture'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const table = pgTable('entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('entries', { schema: { table } });
    const Entry = application.model(table, { name: 'Entry', database });
    const Read = Entry.query({
      input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
      authorize: ({ principal }) => principal.id === 'reader',
      budgets: { maxRows: 1 },
    }, function entryById(input, context) {
      return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
    });
    const api = application.http('entries');
    api.post('read', '/entries/read', {
      input: type({ id: 'string' }), output: type({ found: 'boolean' }),
      __generatedBindings: { Read, generatedCall0: Read },
    }, async ({ input }) => ({ found: (await Read(input)).length > 0 }));
    const graph = applicationGraphFor(application.composition);
    const query = graph?.nodes.find(node => node.kind === 'query');
    const route = graph?.nodes.find(node => node.kind === 'server')?.routes[0];
    expect(route?.functionNative).toHaveProperty('queryBindings', [{
      identifier: 'Read', query: { nodeId: query?.id },
    }]);
    expect(graph?.edges).toContainEqual({
      from: { nodeId: 'server.entries' }, to: { nodeId: query?.id }, relationship: 'reads',
    });
    expect(graph?.nodes.filter(node => node.kind === 'gateway')).toMatchObject([{
      id: 'gateway.entries-http-query-receiver', visibility: 'internal',
      queries: [{ nodeId: query?.id }], deployment: { namespace: 'http-query-capture-system' },
    }]);
    // Finalization must not duplicate inferred nodes across repeated discovery.
    expect(applicationGraphFor(application.composition)?.nodes.filter(node => node.kind === 'gateway')).toHaveLength(1);
    application.gateway('explicit', { queries: [Read], deployment: {
      namespace: 'http-query-capture-system', cursorSecret: { name: 'explicit-cursor', key: 'key' },
    } });
    expect(applicationGraphFor(application.composition)?.nodes.filter(node => node.kind === 'gateway')).toMatchObject([
      { id: 'gateway.explicit', visibility: 'public' },
    ]);
  });

  it('keeps a GET-only query reachable alongside an unrelated explicit gateway', () => {
    const application = app('http-get-with-gateway');
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'http-get-with-gateway', subject: 'reader', audience: ['http-get-with-gateway'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const table = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
    const database = application.database.postgres('entries', { schema: { table } });
    const Entry = application.model(table, { name: 'Entry', database });
    const Read = Entry.query({ input: type({}), output: Entry.schema.select.array(), database,
      authorize: () => true, budgets: { maxRows: 1 },
    }, function aliasedRead(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); });
    const Other = Entry.query({ input: type({}), output: Entry.schema.select.array(), database,
      authorize: () => false, budgets: { maxRows: 1 },
    }, function otherRead(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); });
    application.gateway('other', { queries: [Other], deployment: {
      namespace: 'http-get-with-gateway-system', cursorSecret: { name: 'other-cursor', key: 'key' },
    } });
    application.http('entries').get('read', '/entries', Read);
    const graph = applicationGraphFor(application.composition);
    const query = graph?.nodes.find(node => node.kind === 'query' && node.httpReads?.some(read => read.path === '/entries'));
    const receiver = graph?.nodes.find(node => node.id === 'gateway.entries-http-query-receiver');
    expect(receiver).toMatchObject({ visibility: 'internal', queries: [{ nodeId: query?.id }] });
    expect(applicationGraphFor(application.composition)?.nodes.filter(node => node.id === receiver?.id)).toHaveLength(1);
  });

  it('unifies a default-cursor internal gateway registered before an explicit public gateway onto the shared cursor Secret', () => {
    const application = app('default-cursor-order', { namespace: 'default-cursor-ns' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'default-cursor-order', subject: 'reader', audience: ['default-cursor-order'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const table = pgTable('default_cursor_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('entries', { schema: { table } });
    const Entry = application.model(table, { name: 'DefaultCursorEntry', database });
    const InternalRead = Entry.query({ input: type({}), output: Entry.schema.select.array(), database,
      authorize: () => true, budgets: { maxRows: 1 },
    }, function internalRead(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); });
    const PublicRead = Entry.query({ input: type({}), output: Entry.schema.select.array(), database,
      authorize: () => true, budgets: { maxRows: 1 },
    }, function publicRead(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); });

    // Registered FIRST without cursorSecret (e.g., maintained analytics retention gateway).
    application.gateway('retention', {
      visibility: 'internal',
      queries: [InternalRead],
      deployment: { namespace: 'default-cursor-ns' },
    });
    // Registered SECOND with explicit shared cursorSecret.
    application.gateway('public', {
      queries: [PublicRead],
      deployment: { namespace: 'default-cursor-ns', cursorSecret: { name: 'shared-public-cursor', key: 'key' } },
    });

    const graph = applicationGraphFor(application.composition);
    const retention = graph?.nodes.find(node => node.kind === 'gateway' && node.id === 'gateway.retention');
    const pub = graph?.nodes.find(node => node.kind === 'gateway' && node.id === 'gateway.public');
    expect(retention?.kind === 'gateway' ? retention.cursorSecret : undefined).toMatchObject({
      name: 'shared-public-cursor',
      key: 'key',
    });
    expect(pub?.kind === 'gateway' ? pub.cursorSecret : undefined).toMatchObject({
      name: 'shared-public-cursor',
      key: 'key',
    });
  });

  it('coalesces multiple HTTP servers reading uncovered queries into one lightweight internal receiver without cloning workingSetMiB or replicas, and emits zero receivers when covered by an explicit gateway', () => {
    const application = app('http-receiver-sizing', { namespace: 'http-receiver-sizing' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'http-receiver-sizing', subject: 'reader', audience: ['http-receiver-sizing'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const table = pgTable('sized_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('entries', { schema: { table } });
    const Entry = application.model(table, { name: 'SizedEntry', database });
    const ReadAlpha = Entry.query({
      input: type({}),
      output: Entry.schema.select.array(),
      database,
      authorize: () => true,
      budgets: { maxRows: 10 },
    }, function readSizedAlpha(_input, context) {
      return context.select(Entry).orderBy((entry) => entry.id.asc());
    });
    const ReadBeta = Entry.query({
      input: type({}),
      output: Entry.schema.select.array(),
      database,
      authorize: () => true,
      budgets: { maxRows: 10 },
    }, function readSizedBeta(_input, context) {
      return context.select(Entry).orderBy((entry) => entry.id.desc());
    });

    const api = application.http('api', { workingSetMiB: 512, replicas: 2 });
    api.get('read', '/entries', ReadAlpha);
    api.post('ping', '/ping', {
      input: type({}),
      output: type({ ok: 'true' }),
      authorize: () => true,
    }, async () => ({ ok: true as const }));
    application.http('baseline', { workingSetMiB: 1024, replicas: 3 }).get('read-baseline', '/baseline', ReadBeta);

    const graph = applicationGraphFor(application.composition);
    const server = graph?.nodes.find((node) => node.id === 'server.api');
    const inferredReceivers = graph?.nodes.filter(
      (node) => node.kind === 'gateway' && node.inference === 'http-query-dependencies',
    ) ?? [];
    expect(server).toMatchObject({
      kind: 'server',
      deployment: { workingSetMiB: 512, replicas: 2 },
    });
    expect(inferredReceivers).toHaveLength(1);
    const receiver = inferredReceivers[0];
    expect(receiver).toMatchObject({
      id: 'gateway.http-query-receiver',
      kind: 'gateway',
      visibility: 'internal',
      inference: 'http-query-dependencies',
      deployment: {
        namespace: 'http-receiver-sizing',
      },
    });
    if (receiver?.kind === 'gateway') {
      expect(receiver.queries.map((query) => query.nodeId).sort()).toEqual([
        'query.SizedEntry.readSizedAlpha',
        'query.SizedEntry.readSizedBeta',
      ]);
      expect(receiver.deployment?.workingSetMiB).toBeUndefined();
      expect(receiver.deployment?.replicas).toBe(1);
    }

    // Once an explicit gateway covers both queries, zero inferred receivers remain.
    application.gateway('explicit', {
      queries: [ReadAlpha, ReadBeta],
      deployment: { namespace: 'http-receiver-sizing', cursorSecret: { name: 'explicit-cursor', key: 'key' } },
    });
    const coveredGraph = applicationGraphFor(application.composition);
    expect(coveredGraph?.nodes.filter((node) => node.kind === 'gateway' && node.inference === 'http-query-dependencies')).toEqual([]);
    expect(coveredGraph?.nodes.filter((node) => node.kind === 'gateway').map((node) => node.id)).toEqual(['gateway.explicit']);
  });

  it('retains captured object-store provenance in the public route graph', () => {
    const application = app('typed-http-objects');
    application.provide(ObjectStorage, ObjectStorage.s3({
      bucket: 'typed-http-objects',
      region: 'us-east-1',
      ownership: 'external',
    }));
    const Attachments = application.objectStore('attachments', {
      mode: 'immutable',
      maxObjectBytes: 1_000,
      contentTypes: ['application/octet-stream'],
    });
    const api = application.http('public-api');
    api.post(
      'read-attachment',
      '/attachments/read',
      {
        input: type({ key: 'string' }),
        output: type({ found: 'boolean' }),
        __generatedBindings: { Attachments },
      },
      async ({ input }) => ({ found: (await Attachments.get(input.key)) !== undefined }),
    );

    const graph = applicationGraphFor(application.composition);
    const route = graph?.nodes
      .find((node) => node.kind === 'server')
      ?.routes[0];
    expect(route?.functionNative?.objectBindings).toEqual([{
      identifier: 'Attachments',
      store: { nodeId: 'objectStore.attachments' },
    }]);
    expect(graph?.edges).toContainEqual({
      from: { nodeId: 'server.public-api' },
      to: { nodeId: 'objectStore.attachments' },
      relationship: 'reads',
    });
  });

  it('captures durable workflow calls as generated route bindings', () => {
    const application = app('typed-http-workflow', {
      namespace: 'typed-http-workflow',
    });
    application.provide(
      WorkflowEngine,
      WorkflowEngine.hatchet({ namespace: 'typed-http-workflow' }),
    );
    const Provision = workflow('tenant.provision.v1', {
      input: type({ tenantId: 'string' }),
      output: type({ accepted: 'boolean' }),
    });
    const provision = application.workflow(
      Provision,
      { retries: 1 },
      async () => ({ accepted: true }),
    );
    const api = application.http('public-api');
    api.post(
      'provision-tenant',
      '/tenants/provision',
      {
        input: type({ tenantId: 'string' }),
        output: type({ accepted: 'boolean' }),
        __generatedCalls: [provision],
        __generatedBindings: { provision },
      },
      async ({ input }) =>
        provision(input, { idempotencyKey: input.tenantId }),
    ).public();

    const graph = applicationGraphFor(application.composition);
    const server = graph?.nodes.find(
      (node) => node.kind === 'server' && node.name === 'public-api',
    );
    expect(server?.kind === 'server' ? server.routes[0] : undefined)
      .toMatchObject({
        functionNative: {
          workflowBindings: [{
            identifier: 'provision',
            target: { nodeId: 'workflow.tenant.provision.v1' },
            contract: {
              name: 'tenant.provision',
              version: 'v1',
              input: expect.any(Object),
              output: expect.any(Object),
              signals: [],
            },
          }],
          workflowEngine: {
            interface: 'WorkflowEngine',
            nodeId: 'provider.workflow-engine',
          },
        },
      });
    expect(graph?.edges).toContainEqual({
      from: { nodeId: 'server.public-api' },
      to: { nodeId: 'workflow.tenant.provision.v1' },
      relationship: 'dependsOn',
    });
  });

  it('collects typed routes once and lowers their boundary into the application graph', async () => {
    const application = app('typed-http', { namespace: 'typed-http' });
    const api = application.http('public-api', { replicas: 2 });
    api.post(
      'update-post',
      '/posts/:id',
      {
        input: type({ id: 'string', body: 'string' }),
        output: type({ id: 'string', body: 'string' }),
        authorize: async (_request, context) =>
          context.principal.id !== 'anonymous',
      },
      async ({ input }) => input,
    );
    const createPost = api.post(
      'create-post',
      '/posts',
      {
        input: type({ body: 'string' }),
        output: type({ id: 'string', body: 'string' }),
        authorize: async (_request, context) =>
          context.principal.id !== 'anonymous',
      },
      async ({ input }) => ({ id: 'post-1', body: input.body }),
    );
    createPost.public();

    const graph = applicationGraphFor(application.composition);
    const server = graph?.nodes.find(
      (node) => node.kind === 'server' && node.name === 'public-api',
    );
    expect(server).toMatchObject({
      kind: 'server',
    });
    if (!server || server.kind !== 'server') {
      throw new Error('Expected the function-native HTTP server.');
    }
    expect(server.routes.find(route => route.id === 'create-post')).toMatchObject({
        id: 'create-post',
        method: 'POST',
        path: '/posts',
        authority: { classification: 'public' },
        functionNative: {
          input: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: expect.objectContaining({ type: 'object' }),
          },
          output: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: expect.objectContaining({ type: 'object' }),
          },
          handler: expect.objectContaining({
            source: expect.stringContaining('input'),
          }),
          authorize: expect.objectContaining({
            source: expect.stringContaining('principal'),
          }),
          idempotency: {
            source: 'http-idempotency-key',
            contextScoped: true,
          },
          requestBoundary: {
            durableValues: 'schema-normalized-only',
            rawRequestCapture: 'rejected',
            principal: 'framework-authenticated',
          },
        },
      });
    expect(server.routes.find(route => route.id === 'update-post')).toMatchObject({
        id: 'update-post',
        authority: { classification: 'application-policy' },
      });
    expect(
      graph?.nodes.filter(
        (node) => node.kind === 'server' && node.name === 'public-api',
      ),
    ).toHaveLength(1);
    expect(application.resources.some((resource) => {
      // typecast: narrow heterogeneous resource metadata for the compiler-only
      // workload ownership assertion.
      const candidate = resource as object;
      const metadata = Reflect.get(candidate, 'metadata');
      return metadata !== null
        && typeof metadata === 'object'
        && Reflect.get(metadata, 'name') === 'public-api';
    })).toBe(false);
    await expect(createPost({ body: 'unsafe-local-bypass' })).rejects.toThrow(
      'generated authenticated route boundary',
    );
  });

  it('exposes the admitted idempotency identity without exposing raw headers', () => {
    const application = app('typed-http-idempotency-context');
    const api = application.http('public-api');
    api.post(
      'apply-operation',
      '/operations/apply',
      {
        input: type({ operationId: 'string > 0' }),
        output: type({ operationId: 'string > 0' }),
        authorize: (request, context) =>
          context.idempotencyKey === request.input.operationId,
      },
      async (_request, context) => ({
        operationId: context.idempotencyKey,
      }),
    );

    const route = applicationGraphFor(application.composition)?.nodes
      .find((node) => node.kind === 'server')
      ?.routes[0];
    expect(route?.functionNative?.authorize?.source).toContain(
      'context.idempotencyKey',
    );
    expect(route?.functionNative?.handler.source).toContain(
      'context.idempotencyKey',
    );
    expect(route?.functionNative?.handler.source).not.toContain('headers');
  });

  it('fails closed for duplicate route and server identities', () => {
    const application = app('typed-http-duplicates');
    const api = application.http('public-api');
    const contract = {
      input: type({ body: 'string' }),
      output: type({ body: 'string' }),
    };
    api.post('echo', '/echo', contract, async ({ input }) => input);
    expect(() =>
      api.post('echo', '/other', contract, async ({ input }) => input),
    ).toThrow('already declared');
    expect(() => application.http('public-api')).toThrow('already declared');
  });

  it('models signed webhooks as raw provider admission followed by typed input', () => {
    const application = app('typed-webhook', { namespace: 'typed-webhook' });
    const api = application.http('provider-events');
    const receive = api.webhook(
      'receive-event',
      '/webhooks/provider',
      {
        event: type({ id: 'string > 0', principalScope: 'string > 0', state: "'ready' | 'failed'" }),
        output: type({ received: 'true', id: 'string > 0' }),
        trustPrincipalScope: true,
        authenticate: async request => {
          if (!request.headers['provider-signature']) {
            throw new Error('signature missing');
          }
          return {
            id: new TextDecoder().decode(request.body),
            principalScope: 'example-organization',
            state: 'ready' as const,
          };
        },
      },
      async ({ input }) => ({ received: true as const, id: input.id }),
    );

    const server = applicationGraphFor(application.composition)?.nodes.find(
      (node) => node.kind === 'server' && node.name === 'provider-events',
    );
    expect(server?.kind === 'server' ? server.routes[0] : undefined)
      .toMatchObject({
        path: '/webhooks/provider',
        authority: { classification: 'public' },
        functionNative: {
          trustPrincipalScope: true,
          webhookAuthentication: {
            source: expect.stringContaining('provider-signature'),
          },
          requestBoundary: {
            durableValues: 'schema-normalized-only',
            rawRequestCapture: 'rejected',
            principal: 'provider-authenticated',
          },
        },
      });
    expect(typeof receive).toBe('function');
  });

  it('declares typed webhook response headers in the graph and refuses reserved names', () => {
    const application = app('typed-webhook-headers', { namespace: 'typed-webhook-headers' });
    const api = application.http('provider-events');
    const contract = {
      event: type({ id: 'string > 0', nonce: 'string' }),
      output: type({ received: 'true' }),
      authenticate: async (request: { readonly body: Uint8Array }) => ({ id: new TextDecoder().decode(request.body), nonce: 'n' }),
    };
    api.webhook('verify', '/webhooks/verify', { ...contract, responseHeaders: ['neutral-verification'] },
      async ({ input }, context) => {
        context.response.setHeader('neutral-verification', input.nonce);
        // @ts-expect-error Only declared response header names are accepted.
        context.response.setHeader('neutral-other', input.nonce);
        return { received: true as const };
      });
    for (const reserved of ['set-cookie', 'content-type', 'access-control-allow-origin', 'x-archimancy-request-error', 'Neutral-Upper', 'a', 'a'] as const) {
      expect(() => api.webhook('reserved-' + reserved.length, '/webhooks/reserved-' + reserved.length,
        { ...contract, responseHeaders: reserved === 'a' ? ['a', 'a'] : [reserved] }, async () => ({ received: true as const })))
        .toThrow('responseHeaders');
    }
    const server = applicationGraphFor(application.composition)?.nodes.find(
      (node) => node.kind === 'server' && node.name === 'provider-events',
    );
    expect(server?.kind === 'server' ? server.routes.find(route => route.id === 'verify')?.functionNative?.responseHeaders : undefined)
      .toEqual(['neutral-verification']);
  });

  it('declares ownership verification on the webhook route itself and refuses malformed declarations', () => {
    const application = app('typed-webhook-verification', { namespace: 'typed-webhook-verification' });
    const api = application.http('provider-events');
    const contract = {
      event: type({ id: 'string > 0' }),
      output: type({ received: 'true' }),
      authenticate: async (request: { readonly body: Uint8Array }) => ({ id: new TextDecoder().decode(request.body) }),
    };
    api.webhook('challenged', '/webhooks/challenged', {
      ...contract,
      verification: {
        style: 'query',
        respond: request => request.query.challenge === undefined ? undefined : { text: request.query.challenge },
      },
    }, async () => ({ received: true as const }));
    api.webhook('confirmed', '/webhooks/confirmed', {
      ...contract,
      verification: { style: 'body', respond: async () => ({ acknowledged: true as const }) },
    }, async () => ({ received: true as const }));
    for (const verification of [
      { style: 'header', respond: () => undefined },
      { style: 'query' },
      { style: 'query', respond: () => undefined, extra: true },
    ]) {
      expect(() => api.webhook(`malformed-${Object.keys(verification).length}${String(verification.style)}`, '/webhooks/malformed', {
        ...contract,
        // @ts-expect-error The verification shape is checked when it is declared.
        verification,
      }, async () => ({ received: true as const }))).toThrow('verification must be');
    }
    const server = applicationGraphFor(application.composition)?.nodes.find(
      (node) => node.kind === 'server' && node.name === 'provider-events',
    );
    const routes = server?.kind === 'server' ? server.routes : [];
    // One POST route each: GET verification is answered by the same route, never a second server.
    expect(routes.map(route => [route.id, route.method, route.functionNative?.webhookVerificationStyle])).toEqual([
      ['challenged', 'POST', 'query'],
      ['confirmed', 'POST', 'body'],
    ]);
    expect(routes[0]?.functionNative?.webhookVerification?.source).toContain('request.query.challenge');
    expect(applicationGraphFor(application.composition)?.nodes.filter(node => node.kind === 'server')).toHaveLength(1);
  });

  it('captures direct model operations without an author-declared dependency map', () => {
    const posts = pgTable('function_native_http_posts', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
      revision: text('revision').notNull().default(''),
    });
    const application = app('typed-http-model', {
      namespace: 'typed-http-model',
    });
    const Database = application.database.postgres('main', {
      schema: { posts },
    });
    const Post = application.model(posts, { name: 'Post', database: Database });
    const api = application.http('public-api');
    api.post(
      'create-post',
      '/posts',
      {
        input: type({ id: 'string', body: 'string' }),
        output: type({
          identity: 'string',
          value: { id: 'string', body: 'string', revision: 'string' },
          'revision?': 'string',
        }),
        // Compiler-equivalent metadata; application source never writes this.
        __generatedBindings: { 'Post.create': Post.create },
      },
      async ({ input }) => Post.create(input),
    );

    const route = applicationGraphFor(application.composition)?.nodes
      .find((node) => node.kind === 'server')
      ?.routes[0];
    expect(route?.functionNative?.operationBindings).toEqual([
      {
        identifier: 'Post.create',
        operationId: 'archimancy://models/Post/operations/create',
        runtimeOperationId: 'Post.create',
        command: { nodeId: 'command.models.post.create.v1' },
        handler: { nodeId: 'command-handler.post-models.post.create.v1' },
      },
    ]);
  });

  it('infers a managed read scope for direct model reads reached through helpers', () => {
    const posts = pgTable('function_native_http_read_posts', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
      revision: text('revision').notNull().default(''),
    });
    const application = app('typed-http-model-read', {
      namespace: 'typed-http-model-read',
    });
    const Database = application.database.postgres('main', {
      schema: { posts },
    });
    const Post = application.model(posts, { name: 'Post', database: Database });
    const api = application.http('public-api');
    api.post(
      'list-posts',
      '/posts/list',
      {
        input: type({}),
        output: type({ count: 'number' }),
        // Compiler-equivalent transitive helper metadata.
        __generatedBindings: { 'Post.find': Post.find },
      },
      async () => ({ count: (await Post.find({ limit: 10 })).length }),
    );

    const route = applicationGraphFor(application.composition)?.nodes
      .find((node) => node.kind === 'server')
      ?.routes[0];
    expect(route?.functionNative?.transaction).toMatchObject({
      primaryModel: { nodeId: 'model.post' },
      models: [{ nodeId: 'model.post' }],
      modelBindings: [{
        identifier: 'Post.find',
        model: { nodeId: 'model.post' },
        access: 'read',
      }],
    });
  });

  it('expands maintained-module callable metadata without exposing dependency ceremony', () => {
    const records = pgTable('maintained_callable_records', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull().default(''),
    });
    const application = app('maintained-callable-dependencies');
    const Database = application.database.postgres('main', {
      schema: { records },
    });
    const Record = application.model(records, {
      name: 'Record',
      database: Database,
    });
    const listRecords = async () => Record.find({ limit: 10 });
    bindApplicationCallableDependencies(
      listRecords as (...args: never[]) => unknown,
      [{ identifier: 'Record.find', value: Record.find }],
    );
    const api = application.http('public-api');
    api.post(
      'count-records',
      '/records/count',
      {
        input: type({}),
        output: type({ count: 'number' }),
        // Compiler instrumentation records only the ordinary maintained call.
        __generatedCalls: [listRecords],
      },
      async () => ({ count: (await listRecords()).length }),
    );

    const route = applicationGraphFor(application.composition)?.nodes
      .find((node) => node.kind === 'server')
      ?.routes[0];
    expect(route?.functionNative?.transaction?.modelBindings).toEqual([
      {
        identifier: 'Record.find',
        model: { nodeId: 'model.record' },
        access: 'read',
      },
    ]);
  });
});
