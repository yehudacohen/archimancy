// typecast-file-boundary: Neutral G38 public-routes boundary vertical test suite.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type ApplicationObjectPublicationGrant,
  type ApplicationRelationalContext,
  IdentityProvider,
  ObjectStorage,
  app,
  applicationGraphFor,
  createApplicationFetchGateway,
  createApplicationQueryGateway,
  createApplicationQueryGatewayHttpHandler,
  normalizeApplicationPublicRoutes,
  opaqueApplicationQuerySlug,
  proxyApplicationQueryMultiplex,
  resolveApplicationPublicQuerySlug,
} from '@archimancy/archimancy';
import {
  createApplicationHttpQueryRuntime,
  verifyApplicationHttpQueryAdmission,
} from '@archimancy/archimancy/query-runtime';
import {
  applicationQueryWireIdentifier,
  configureDefaultApplicationBrowserRuntime,
  createApplicationQueryOperation,
  createHttpApplicationQueryTransport,
  defaultApplicationBrowserBaseUrl,
} from '@archimancy/client';
import { createApplicationAdmissionContextV1, isApplicationInternalOnlyPath } from '@archimancy/core';
import { createApplicationIdentityClient } from '@archimancy/identity/client';
import { ArchimancyProvider, useApplicationQueryClient } from '@archimancy/react';
import { ApplicationIdentityProvider, useApplicationIdentityClient } from '@archimancy/react/identity';
import {
  authenticateAgenticStarterRequest,
  handleAgenticProfileIdentityRequest,
  handleAgenticStarterIdentityRequest,
} from '@archimancy/start-agentic/identity-runtime';
import { handleArchimancySsrResponse } from '@archimancy/tanstack-start/server';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationAdmission, testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationFacadeManifest, generatedApplicationFacadeSource } from '../src/application-facade/index.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { generatedApplicationHttpRoutingModule } from '../src/application-http-routing.js';

const testCursorSecret = '0123456789abcdef0123456789abcdef';
function makeItemsTable(name: string) {
  return pgTable(name, {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
  });
}

function fakeRelationalContext(): ApplicationRelationalContext {
  return {
    admittedContext: { values: {}, digestSecret: testCursorSecret },
    trustedContext: {},
    database() { throw new Error('not used'); },
    async run(_binding, handler) { return handler(); },
    async snapshot(_binding, handler) {
      const metadata = { sequence: 5, asOf: new Date(0).toISOString() };
      return { value: await handler(metadata), ...metadata };
    },
    async changes() { return { items: [], retentionFloor: 0, highWatermark: 5 }; },
    async transaction(_binding, handler) {
      return handler({ db: undefined as never, changes: { invalidate() {}, reset() {} } });
    },
    async get() { return undefined; },
    async update() { throw new Error('not used'); },
  };
}

describe('public routes and zero framework branding boundary', () => {
  it('configures neutral public route prefixes, opaque query slugs, custom MCP path, and object publicationPath', () => {
    const application = app('neutral-store', {
      namespace: 'neutral-store-system',
      publicRoutes: {
        basePath: '/api',
        mcpBasePath: '/mcp',
        hideFrameworkRoutes: true,
        opaqueQuerySlugs: true,
      },
    });
    const itemsTable = makeItemsTable('neutral_store_items');
    const database = application.database.postgres('main', { schema: { neutralItems: itemsTable } });
    const Item = application.model(itemsTable, { name: 'NeutralCatalogRead', database });
    const mediaPublication = Item.view('resolvePublication', {
      input: type({ publicationId: 'string' }),
      output: type({ publicationId: 'string', audience: "'public' | 'private'", revision: 'string', key: 'string',
        size: 'number', contentType: 'string', sha256: 'string' }).or('null'),
      database,
      authorize: () => true,
      run: async () => null,
    }).resolvePublication;
    const media = application.objectStore('media', {
      mode: 'immutable',
      maxObjectBytes: 1_048_576,
      contentTypes: ['image/webp'],
      browser: { upload: 'none', download: 'none' },
      provider: ObjectStorage.s3({ bucket: 'neutral-media-bucket', region: 'us-east-1' }),
      publication: mediaPublication,
      publicationPath: '/images',
    });
    const categories = application.query('NeutralCatalogRead.categories', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: ['alpha'] }),
    }).public({ anonymous: true, route: 'categories' });
    const featured = application.query('NeutralCatalogRead.featuredSecretInternalName', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: ['beta'] }),
    }).public({ anonymous: true });

    application.mcp('catalog', {
      resource: 'https://store.example.test/mcp/catalog',
      tools: [
        { name: 'create_item', operation: Item.create, description: 'Creates an item.' },
      ],
      authorizationServers: ['https://identity.example.test'],
    });

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph.');
    expect(graph.metadata.publicRoutes).toEqual({
      basePath: '/api',
      mcpBasePath: '/mcp',
      hideFrameworkRoutes: true,
      opaqueQuerySlugs: true,
    });

    // Explicit public route propagates to both query node and client wire identifier.
    expect(applicationQueryWireIdentifier(categories.operation)).toBe('categories');
    const queryNodes = graph.nodes.filter((node) => node.kind === 'query');
    const categoriesNode = queryNodes.find((node) => node.name === 'NeutralCatalogRead.categories');
    const featuredNode = queryNodes.find((node) => node.name === 'NeutralCatalogRead.featuredSecretInternalName');
    expect(categoriesNode?.publicRoute).toBe('categories');
    expect(featuredNode?.publicRoute).toBeUndefined();

    // Deterministic opaque slug hides internal contract names when no explicit route is authored.
    const resolvedExplicit = resolveApplicationPublicQuerySlug(
      'NeutralCatalogRead.categories',
      categoriesNode?.publicRoute,
      graph.metadata.publicRoutes?.opaqueQuerySlugs,
    );
    const resolvedOpaque = resolveApplicationPublicQuerySlug(
      'NeutralCatalogRead.featuredSecretInternalName',
      featuredNode?.publicRoute,
      graph.metadata.publicRoutes?.opaqueQuerySlugs,
    );
    if (resolvedOpaque === undefined) throw new Error('Expected an opaque slug.');
    expect(resolvedExplicit).toBe('categories');
    expect(resolvedOpaque).toBe(opaqueApplicationQuerySlug('NeutralCatalogRead.featuredSecretInternalName'));
    expect(resolvedOpaque).toMatch(/^q_[0-9a-f]{16}$/);
    expect(resolvedOpaque.toLowerCase()).not.toContain('featured');
    expect(resolvedOpaque.toLowerCase()).not.toContain('archimancy');

    // MCP server defaults to /mcp/<name> (never /__archimancy/mcp/<name>).
    const mcpNode = graph.nodes.find((node) => node.kind === 'mcpServer');
    expect(mcpNode?.path).toBe('/mcp/catalog');
    expect(mcpNode?.path).not.toContain('__archimancy');

    // Object store records publicationPath and emits neutral URLs.
    const storeNode = graph.nodes.find((node) => node.kind === 'objectStore');
    expect(storeNode?.publicationPath).toBe('/images');
    expect(media.getPublishedObjectUrl('pub-abc')).toBe('/images/pub-abc');
    expect(media.getPublishedObjectUrl('pub-abc', { publicOrigin: 'https://cdn.example.test' }))
      .toBe('https://cdn.example.test/images/pub-abc');
  });

  it('rejects exposing internal or health paths through app.expose fail-closed', () => {
    const application = app('neutral-expose-guard', { namespace: 'neutral-expose-guard' });
    for (const [index, forbidden] of [
      '/healthz',
      '/readyz',
      '/live',
      '/ready',
      '/-/healthz',
      '/-/readyz',
      '/internal',
      '/internal/admin',
      '/__archimancy/v1/healthz',
      '/__archimancy/v1/readyz',
      '/__archimancy/v1/readyz/local',
      '/__archimancy/v1/internal/actors/invoke',
    ].entries()) {
      expect(isApplicationInternalOnlyPath(forbidden)).toBe(true);
      expect(() => application.expose(`web-${index}`, {
        service: 'web',
        hostnames: ['store.example.test'],
        path: forbidden,
      })).toThrow(/internal or probe path/i);
    }
    expect(isApplicationInternalOnlyPath('/api/queries/categories/snapshot')).toBe(false);
    expect(isApplicationInternalOnlyPath('/images/abc')).toBe(false);
    expect(isApplicationInternalOnlyPath('/mcp/catalog')).toBe(false);
  });

  it('serves neutral query snapshots and multiplex without leaking framework routes, headers, or internal contract names', async () => {
    const application = app('neutral-query-runtime', {
      publicRoutes: { basePath: '/api', hideFrameworkRoutes: true, opaqueQuerySlugs: true },
    });
    const itemsTable = makeItemsTable('neutral_runtime_items');
    const database = application.database.postgres('main', { schema: { neutralItems: itemsTable } });
    const Item = application.model(itemsTable, { name: 'InternalCatalogRead', database });
    const categories = application.query('InternalCatalogRead.publicCategories', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: ['books', 'records'] }),
    }).public({ anonymous: true, route: 'categories' });
    const featured = application.query('InternalCatalogRead.secretFeaturedList', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: ['featured-1'] }),
    }).public({ anonymous: true });

    const opaqueSlug = opaqueApplicationQuerySlug('InternalCatalogRead.secretFeaturedList');
    const context = fakeRelationalContext();
    const fetchGateway = createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: () => testApplicationAdmission('viewer', { authorityRevision: 'v1' }),
      },
      cursorSecret: testCursorSecret,
      basePath: '/api',
      hideFrameworkRoutes: true,
      query: { queries: [categories, featured], context: () => context },
      queryRoutes: {
        routeAliases: {
          categories: 'InternalCatalogRead.publicCategories',
          [opaqueSlug]: 'InternalCatalogRead.secretFeaturedList',
        },
        hideInternalIds: true,
        wireProtocol: 'neutral',
      },
    });

    // 1. Neutral public slug works and leaks zero framework or internal contract names.
    const categoriesResponse = await fetchGateway.handle(new Request('https://store.example.test/api/queries/categories/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(categoriesResponse.status).toBe(200);
    const categoriesText = await categoriesResponse.text();
    const categoriesBody = JSON.parse(categoriesText) as Record<string, unknown>;
    expect(categoriesBody.protocol).toBe('query/v1');
    expect(categoriesBody.query).toBe('categories');
    expect(categoriesBody.value).toEqual({ items: ['books', 'records'] });
    expect(categoriesResponse.headers.get('server-timing')).toMatch(/^query;dur=\d+(?:\.\d+)?$/);
    expect(categoriesText.toLowerCase()).not.toContain('archimancy');
    expect(categoriesText).not.toContain('InternalCatalogRead');
    for (const [headerName, headerValue] of categoriesResponse.headers.entries()) {
      expect(headerName.toLowerCase()).not.toContain('archimancy');
      expect(headerValue.toLowerCase()).not.toContain('archimancy');
      expect(headerValue).not.toContain('InternalCatalogRead');
    }

    // 2. Deterministic opaque slug works and leaks zero internal names.
    const opaqueResponse = await fetchGateway.handle(new Request(`https://store.example.test/api/queries/${opaqueSlug}/snapshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(opaqueResponse.status).toBe(200);
    const opaqueText = await opaqueResponse.text();
    expect(JSON.parse(opaqueText)).toMatchObject({
      protocol: 'query/v1',
      query: opaqueSlug,
      value: { items: ['featured-1'] },
    });
    expect(opaqueText.toLowerCase()).not.toContain('archimancy');
    expect(opaqueText).not.toContain('secretFeaturedList');

    // 3. Raw internal contract name returns 404 when hideInternalIds is true.
    const rawInternal = await fetchGateway.handle(new Request('https://store.example.test/api/queries/InternalCatalogRead.publicCategories/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(rawInternal.status).toBe(404);

    // 4. Legacy /__archimancy/v1/... path returns 404 when hideFrameworkRoutes is true.
    const legacy = await fetchGateway.handle(new Request('https://store.example.test/__archimancy/v1/queries/categories/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(legacy.status).toBe(404);

    // 5. Query multiplex proxy honors neutral basePath (/api/queries/multiplex).
    const directQueryGateway = createApplicationQueryGateway({
      cursorSecret: testCursorSecret,
      queries: [categories, featured],
      context: () => context,
      authenticate: () => ({
        principal: testApplicationAdmission('viewer', { authorityRevision: 'v1' }).principal,
        admittedContext: context.admittedContext,
      }),
    });
    const directQueryHttp = createApplicationQueryGatewayHttpHandler(directQueryGateway, {
      basePath: '/api/queries',
      routeAliases: { categories: 'InternalCatalogRead.publicCategories' },
      hideInternalIds: true,
      wireProtocol: 'neutral',
    });
    const controller = new AbortController();
    const multiplexResponse = await proxyApplicationQueryMultiplex(
      new Request('https://store.example.test/api/queries/multiplex', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          subscriptions: [{ id: 's1', query: 'categories', input: {}, cursor: String(categoriesBody.cursor) }],
        }),
        signal: controller.signal,
      }),
      {
        basePath: '/api',
        resolve: (slug) => (slug === 'categories' ? { id: 'local', handle: directQueryHttp } : undefined),
      },
    );
    expect(multiplexResponse?.status).toBe(200);
    controller.abort();
    await multiplexResponse?.body?.cancel();
  });

  it('serves published objects on custom publicationPath and hides legacy framework paths', async () => {
    const payload = new TextEncoder().encode('neutral-image-bytes');
    const sha256 = createHash('sha256').update(payload).digest('hex');
    const grant: ApplicationObjectPublicationGrant = {
      publicationId: 'pub-hero',
      revision: '1',
      audience: 'public',
      key: 'hero.webp',
      size: payload.byteLength,
      contentType: 'image/webp',
      sha256,
    };

    const gateway = createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: () => undefined,
      },
      cursorSecret: testCursorSecret,
      basePath: '/api',
      hideFrameworkRoutes: true,
      objects: [{
        name: 'media',
        mode: 'immutable',
        maxObjectBytes: 1_048_576,
        contentTypes: ['image/webp'],
        browser: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 300 },
        publicCacheControl: 'immutable',
        publicationPath: '/images',
        async publication(_request, publicationId) {
          return publicationId === 'pub-hero' ? grant : null;
        },
        runtime: {
          readVerified: vi.fn(async () => payload),
          get: vi.fn(),
          head: vi.fn(),
          put: vi.fn(),
          delete: vi.fn(),
          signUpload: vi.fn(),
          signDownload: vi.fn(),
        },
      }],
    });

    const ok = await gateway.handle(new Request('https://store.example.test/images/pub-hero', { method: 'GET' }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/webp');
    expect(ok.headers.get('server-timing')).toMatch(/^object;dur=\d+(?:\.\d+)?$/);
    for (const [headerName, headerValue] of ok.headers.entries()) {
      expect(headerName.toLowerCase()).not.toContain('archimancy');
      expect(headerValue.toLowerCase()).not.toContain('archimancy');
    }

    const head = await gateway.handle(new Request('https://store.example.test/images/pub-hero', { method: 'HEAD' }));
    expect(head.status).toBe(200);

    // Legacy framework publication route returns 404 when hideFrameworkRoutes is true.
    const legacy = await gateway.handle(new Request('https://store.example.test/__archimancy/v1/objects/media/publications/pub-hero', { method: 'GET' }));
    expect(legacy.status).toBe(404);
  });

  it('emits neutral public-routes metadata, http routing, and strict external boundary checks in compiler output', async () => {
    const application = app('neutral-compiled', {
      namespace: 'neutral-compiled-system',
      publicRoutes: {
        basePath: '/api',
        mcpBasePath: '/mcp',
        hideFrameworkRoutes: true,
        opaqueQuerySlugs: true,
      },
    });
    application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
    const itemsTable = makeItemsTable('neutral_compiled_items');
    const database = application.database.postgres('main', { schema: { neutralItems: itemsTable } });
    const Item = application.model(itemsTable, { name: 'NeutralItems', database });
    const mediaPublication = Item.view('resolvePublication', {
      input: type({ publicationId: 'string' }),
      output: type({ publicationId: 'string', audience: "'public' | 'private'", revision: 'string', key: 'string',
        size: 'number', contentType: 'string', sha256: 'string' }).or('null'),
      database,
      authorize: () => true,
      run: async () => null,
    }).resolvePublication;
    application.objectStore('media', {
      mode: 'immutable',
      maxObjectBytes: 1_048_576,
      contentTypes: ['image/webp'],
      browser: { upload: 'none', download: 'none' },
      provider: ObjectStorage.s3({ bucket: 'neutral-compiled-media', region: 'us-east-1' }),
      publication: mediaPublication,
      publicationPath: '/images',
    });
    const listItems = application.query('NeutralItems.list', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: [] }),
    }).public({ anonymous: true, route: 'items' });
    application.gateway('internal-media', {
      visibility: 'internal',
      queries: [mediaPublication],
      deployment: {
        namespace: 'neutral-compiled-system',
        cursorSecret: { name: 'cursor', key: 'secret' },
        authenticate: async () => {
          throw new Error('The compiled-route fixture never authenticates.');
        },
      },
    });
    application.gateway('public', {
      visibility: 'public',
      queries: [listItems],
      deployment: {
        namespace: 'neutral-compiled-system',
        cursorSecret: { name: 'cursor', key: 'secret' },
        authenticate: async () => {
          throw new Error('The compiled-route fixture never authenticates.');
        },
      },
    });

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected the application graph.');
    const modules = generatedApplicationFetchGatewayModules(graph);
    expect(modules).toBeDefined();
    const publicRoutesSource = modules?.files['public-routes.generated.json'];
    expect(publicRoutesSource).toBeDefined();
    const parsedPublicRoutes = JSON.parse(publicRoutesSource ?? '{}') as Record<string, unknown>;
    expect(parsedPublicRoutes).toEqual({
      basePath: '/api',
      mcpBasePath: '/mcp',
      hideFrameworkRoutes: true,
      opaqueQuerySlugs: true,
      publicationPaths: ['/images'],
    });
    expect((publicRoutesSource ?? '').toLowerCase()).not.toContain('archimancy');

    // Fetch gateway enforces external gateway boundary (404 on internal/probe & /__archimancy/* paths).
    const gatewaySource = modules?.files['gateway.generated.ts'] ?? '';
    expect(gatewaySource).toContain('isExternalGatewayRequest');
    expect(gatewaySource).toContain('isInternalOnlyGatewayPath');
    expect(gatewaySource).toContain('hidePublicFrameworkRoutes');
    expect(gatewaySource).toContain('upstream;dur=');
    expect(gatewaySource).not.toContain('archimancy-proxy;dur=');

    // Generated HTTP routing recognizes both /api and /images.
    const httpRouting = generatedApplicationHttpRoutingModule([], {
      basePath: '/api',
      publicationPaths: ['/images'],
    });
    expect(httpRouting).toContain('"/api"');
    expect(httpRouting).toContain('"/images"');

    // SSR response emits neutral Server-Timing header with zero framework branding.
    const ssrResponse = await handleArchimancySsrResponse(
      new Request('https://store.example.test/', { headers: { 'accept-encoding': 'identity' } }),
      async () => new Response('<!doctype html><html><body><h1>Neutral Store</h1></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );
    expect(ssrResponse).toBeInstanceOf(Response);
    if (!(ssrResponse instanceof Response)) throw new Error('Expected Response');
    expect(ssrResponse.headers.get('server-timing')).toMatch(/^ssr;dur=\d+(?:\.\d+)?$/);
    for (const [headerName, headerValue] of ssrResponse.headers.entries()) {
      expect(headerName.toLowerCase()).not.toContain('archimancy');
      expect(headerValue.toLowerCase()).not.toContain('archimancy');
    }

    // Normalization helper rejects framework-branded public prefixes.
    expect(() => normalizeApplicationPublicRoutes({ basePath: '/__archimancy/v1' })).toThrow(/invalid path segment|must not/i);
    expect(() => normalizeApplicationPublicRoutes({ mcpBasePath: '/__archimancy/mcp' })).toThrow(/invalid path segment|must not/i);
  });

  it('emits matching explicit and opaque publicRoute slugs across facade manifest, browser/server facades, and query gateway under hideInternalIds', async () => {
    const application = app('neutral-facade-slugs', {
      namespace: 'neutral-facade-slugs',
      publicRoutes: {
        basePath: '/api',
        hideFrameworkRoutes: true,
        opaqueQuerySlugs: true,
      },
    });
    const itemsTable = makeItemsTable('neutral_facade_items');
    const database = application.database.postgres('main', { schema: { neutralItems: itemsTable } });
    const Item = application.model(itemsTable, { name: 'CatalogItem', database });
    const listPublic = Item.view('listPublic', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      authorize: () => true,
      run: async () => ({ items: ['book-a'] }),
    }).listPublic;
    const internalFeatured = Item.view('internalFeatured', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      authorize: () => true,
      run: async () => ({ items: ['featured-a'] }),
    }).internalFeatured;
    listPublic.public({ anonymous: true, route: 'catalog-items' });
    internalFeatured.public({ anonymous: true });

    const topSummary = application.query('CatalogItem.summary', {
      input: type({}),
      output: type({ total: 'number' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ total: 42 }),
    }).public({ anonymous: true, route: 'summary' });

    const topSecret = application.query('CatalogItem.secretMetrics', {
      input: type({}),
      output: type({ total: 'number' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ total: 7 }),
    }).public({ anonymous: true });

    application.gateway('public', {
      visibility: 'public',
      queries: [listPublic, internalFeatured, topSummary, topSecret],
      deployment: {
        namespace: 'neutral-facade-slugs',
        cursorSecret: { name: 'cursor', key: 'secret' },
        authenticate: async () => testApplicationAdmission('viewer', { authorityRevision: 'v1' }),
      },
    });

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');

    const manifest = applicationFacadeManifest(graph, {
      operationExports: [
        { name: 'catalogSummary', operationId: topSummary.operation.id },
        { name: 'catalogSecretMetrics', operationId: topSecret.operation.id },
      ],
    });
    const modelManifest = manifest.models.find((model) => model.name === 'CatalogItem');
    const listPublicManifest = modelManifest?.operations.find((op) => op.name === 'listPublic');
    const internalFeaturedManifest = modelManifest?.operations.find((op) => op.name === 'internalFeatured');
    const topSummaryManifest = manifest.operations.find((op) => op.id === topSummary.operation.id);
    const topSecretManifest = manifest.operations.find((op) => op.id === topSecret.operation.id);

    const expectedFeaturedSlug = opaqueApplicationQuerySlug(internalFeatured.operation.id);
    const expectedSecretSlug = opaqueApplicationQuerySlug(topSecret.operation.id);

    expect(listPublicManifest?.publicRoute).toBe('catalog-items');
    expect(internalFeaturedManifest?.publicRoute).toBe(expectedFeaturedSlug);
    expect(topSummaryManifest?.publicRoute).toBe('summary');
    expect(topSecretManifest?.publicRoute).toBe(expectedSecretSlug);

    const browserSource = generatedApplicationFacadeSource(manifest, 'browser', { browserBaseUrl: '/api' });
    const serverSource = generatedApplicationFacadeSource(manifest, 'server');
    expect(browserSource).toContain('configureDefaultApplicationBrowserRuntime({ baseUrl: "/api" });');
    for (const source of [browserSource, serverSource]) {
      expect(source).toContain('"publicRoute":"catalog-items"');
      expect(source).toContain(`"publicRoute":${JSON.stringify(expectedFeaturedSlug)}`);
      expect(source).toContain('"publicRoute":"summary"');
      expect(source).toContain(`"publicRoute":${JSON.stringify(expectedSecretSlug)}`);
    }

    // Build real query gateway with the exact routeAliases derived from resolved slugs and hideInternalIds: true.
    const routeAliases: Record<string, string> = {
      summary: topSummary.id,
      [expectedSecretSlug]: topSecret.id,
    };
    const context = fakeRelationalContext();
    const fetchGateway = createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: () => testApplicationAdmission('viewer', { authorityRevision: 'v1' }),
      },
      cursorSecret: testCursorSecret,
      basePath: '/api',
      hideFrameworkRoutes: true,
      query: { queries: [topSummary, topSecret], context: () => context },
      queryRoutes: {
        routeAliases,
        hideInternalIds: true,
        wireProtocol: 'neutral',
      },
    });

    const gatewayFetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => fetchGateway.handle(new Request(input, init)),
      { preconnect() {} },
    );
    const transport = createHttpApplicationQueryTransport({
      baseUrl: 'https://store.example.test/api',
      fetch: gatewayFetch,
    });

    // Execute generated facade contracts via applicationQueryWireIdentifier -> 200 OK.
    const emittedFeaturedOp = createApplicationQueryOperation({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: internalFeatured.operation.id,
      model: 'CatalogItem',
      name: 'internalFeatured',
      operation: 'query',
      transport: 'query',
      ...(internalFeaturedManifest?.publicRoute ? { publicRoute: internalFeaturedManifest.publicRoute } : {}),
    });
    const emittedSummaryOp = createApplicationQueryOperation({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: topSummary.operation.id,
      model: 'Application',
      name: 'CatalogItem.summary',
      operation: 'query',
      transport: 'query',
      ...(topSummaryManifest?.publicRoute ? { publicRoute: topSummaryManifest.publicRoute } : {}),
    });
    const emittedSecretOp = createApplicationQueryOperation({
      apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation',
      id: topSecret.operation.id,
      model: 'Application',
      name: 'CatalogItem.secretMetrics',
      operation: 'query',
      transport: 'query',
      ...(topSecretManifest?.publicRoute ? { publicRoute: topSecretManifest.publicRoute } : {}),
    });

    expect(applicationQueryWireIdentifier(emittedFeaturedOp.operation)).toBe(expectedFeaturedSlug);
    expect(applicationQueryWireIdentifier(emittedSummaryOp.operation)).toBe('summary');
    expect(applicationQueryWireIdentifier(emittedSecretOp.operation)).toBe(expectedSecretSlug);

    const summarySnapshot = await transport.snapshot(applicationQueryWireIdentifier(emittedSummaryOp.operation), {});
    expect(summarySnapshot.value).toEqual({ total: 42 });
    const secretSnapshot = await transport.snapshot(applicationQueryWireIdentifier(emittedSecretOp.operation), {});
    expect(secretSnapshot.value).toEqual({ total: 7 });

    // Raw internal contract ID returns 404 under hideInternalIds: true.
    const rawInternalResponse = await fetchGateway.handle(new Request(
      `https://store.example.test/api/queries/${encodeURIComponent(topSecret.operation.id)}/snapshot`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: {} }),
      },
    ));
    expect(rawInternalResponse.status).toBe(404);
  });

  it('keeps configured Ory OAuth and Kratos account callbacks working under hideFrameworkRoutes while returning 404 for other /__archimancy/* paths', async () => {
    const application = app('neutral-identity-callbacks', {
      namespace: 'neutral-identity-callbacks',
      publicRoutes: {
        basePath: '/api',
        mcpBasePath: '/mcp',
        hideFrameworkRoutes: true,
        opaqueQuerySlugs: true,
      },
    });
    application.provide(IdentityProvider, {
      kind: 'identity-provider',
      authenticate: async () => undefined,
      handle: async (request, context) => new Response(JSON.stringify({
        pathname: new URL(request.url).pathname,
        context,
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    });

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const modules = generatedApplicationFetchGatewayModules(graph);
    if (!modules) throw new Error('Expected generated gateway modules.');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-public-routes-gateway-'));
    try {
      await symlink(resolve(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
      for (const [relativePath, content] of Object.entries(modules.files)) {
        const target = join(root, relativePath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      // static-import-exception: executes the compiler-emitted gateway module generated into a temporary directory.
      const imported = await import(pathToFileURL(join(root, 'gateway.generated.ts')).href) as {
        readonly gateway: { handle(request: Request): Promise<Response> };
      };
      const externalHeaders = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'store.example.test' };

      // 1. Configured OAuth callback passes through to identityHttp.
      const oauthResponse = await imported.gateway.handle(new Request(
        'https://store.example.test/__archimancy/v1/identity/oauth/login?login_challenge=c1',
        { headers: externalHeaders },
      ));
      expect(oauthResponse.status).toBe(200);
      expect(await oauthResponse.json()).toEqual({
        pathname: '/__archimancy/v1/identity/oauth/login',
        context: { accountPath: '/account', basePath: '/api', identityBasePath: '/api/identity' },
      });

      // 2. Configured Kratos internal account entry passes through to identityHttp.
      const accountEntryResponse = await imported.gateway.handle(new Request(
        'https://store.example.test/__archimancy/v1/identity/account/login?flow=f1',
        { headers: externalHeaders },
      ));
      expect(accountEntryResponse.status).toBe(200);
      expect(await accountEntryResponse.json()).toEqual({
        pathname: '/__archimancy/v1/identity/account/login',
        context: { accountPath: '/account', basePath: '/api', identityBasePath: '/api/identity' },
      });

      // 3. Neutral /api/identity/* passes through with basePath and identityBasePath context.
      const neutralIdentityResponse = await imported.gateway.handle(new Request(
        'https://store.example.test/api/identity/flows/login',
        { method: 'POST', headers: externalHeaders },
      ));
      expect(neutralIdentityResponse.status).toBe(200);
      expect(await neutralIdentityResponse.json()).toEqual({
        pathname: '/api/identity/flows/login',
        context: { accountPath: '/account', basePath: '/api', identityBasePath: '/api/identity' },
      });

      // 4. All other external /__archimancy/* endpoints return 404.
      for (const blockedPath of [
        '/__archimancy/v1/queries/categories/snapshot',
        '/__archimancy/v1/objects/media/publications/pub-1',
        '/__archimancy/mcp/catalog',
        '/__archimancy/v1/readyz',
        '/__archimancy/v1/readyz/local',
        '/__archimancy/v1/healthz',
        '/__archimancy/v1/identity/session',
        '/__archimancy/v1/identity/flows/login',
      ]) {
        const blocked = await imported.gateway.handle(new Request(`https://store.example.test${blockedPath}`, {
          headers: externalHeaders,
        }));
        expect(blocked.status, `expected 404 for ${blockedPath}`).toBe(404);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('handles /api/identity/session and /api/identity/* in start-agentic identity runtime under basePath /api', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'neutral-store');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'https://identity.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'https://identity-admin.example.test');
    vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://store.example.test');
    try {
      // Stale/malformed workspace cookie degrades cleanly on GET /api/identity/session.
      const sessionAdmission = await authenticateAgenticStarterRequest(
        new Request('https://store.example.test/api/identity/session', {
          headers: { cookie: 'archimancy_workspace=stale-workspace' },
        }),
      );
      expect(sessionAdmission.principal.roles).toEqual(['authenticated']);

      // Starter identity HTTP routes work under /api/identity/*.
      const starterAccount = await handleAgenticStarterIdentityRequest(
        new Request('https://store.example.test/api/identity/account'),
        { basePath: '/api', identityBasePath: '/api/identity' },
      );
      expect(starterAccount.status).toBe(200);
      expect(await starterAccount.json()).toMatchObject({ kind: 'account' });

      const starterFlow = await handleAgenticStarterIdentityRequest(
        new Request('https://store.example.test/api/identity/flows/login', { method: 'POST' }),
        { basePath: '/api' },
      );
      expect(starterFlow.status).toBe(201);
      expect(await starterFlow.json()).toMatchObject({ kind: 'flow', flowKind: 'login' });

      // Profile identity HTTP routes work under /api/identity/*.
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({
        id: 'kratos-flow-1',
        request_url: 'https://identity.example.test/self-service/login?flow=kratos-flow-1',
        ui: { action: 'https://identity.example.test/self-service/login', method: 'POST', nodes: [] },
      })));
      const profileFlow = await handleAgenticProfileIdentityRequest(
        new Request('https://store.example.test/api/identity/flows/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }),
        'starter',
        { basePath: '/api', identityBasePath: '/api/identity' },
      );
      expect(profileFlow.status).toBe(201);
      expect(await profileFlow.json()).toMatchObject({ kind: 'flow', flowKind: 'login', id: 'login~kratos-flow-1' });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('propagates configured browser base URL through defaultApplicationBrowserBaseUrl, ArchimancyProvider, and ApplicationIdentityProvider', async () => {
    const previous = defaultApplicationBrowserBaseUrl();
    try {
      expect(previous).toBe('/__archimancy/v1');
      configureDefaultApplicationBrowserRuntime({ baseUrl: '/api' });
      expect(defaultApplicationBrowserBaseUrl()).toBe('/api');

      const requestedUrls: string[] = [];
      const mockFetch = Object.assign(
        async (input: RequestInfo | URL) => {
          requestedUrls.push(String(input));
          return new Response(JSON.stringify({
            protocol: 'archimancy.identityHttp/v1alpha1',
            kind: 'session',
            authenticated: false,
            assurance: [],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
        { preconnect() {} },
      );

      const queryUrls: string[] = [];
      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        queryUrls.push(String(input));
        return new Response(JSON.stringify({
          protocol: 'query/v1',
          kind: 'snapshot',
          query: 'categories',
          inputKey: '{}',
          cursor: 'c1',
          capability: 'resetOnly',
          generatedAt: new Date(0).toISOString(),
          value: { items: ['ok'] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchSpy);

      let capturedIdentityClient: ReturnType<typeof useApplicationIdentityClient> | undefined;
      let capturedQueryClient: ReturnType<typeof useApplicationQueryClient> | undefined;
      function Probe() {
        capturedQueryClient = useApplicationQueryClient();
        capturedIdentityClient = useApplicationIdentityClient();
        return createElement('span', null, 'ok');
      }

      const html = renderToStaticMarkup(createElement(
        ArchimancyProvider,
        null,
        createElement(
          ApplicationIdentityProvider,
          { fetch: mockFetch },
          createElement(Probe),
        ),
      ));
      expect(html).toBe('<span>ok</span>');
      if (!capturedQueryClient || !capturedIdentityClient) {
        throw new Error('Expected provider clients.');
      }

      // Verify ApplicationIdentityProvider defaulted its client baseUrl to /api/identity.
      await capturedIdentityClient.session();
      expect(requestedUrls).toEqual(['/api/identity/session']);

      // Verify ArchimancyProvider defaulted its query transport baseUrl to /api.
      await capturedQueryClient.transport.snapshot('categories', {});
      expect(queryUrls).toEqual(['/api/queries/categories/snapshot']);

      // Verify standalone createApplicationIdentityClient() also honors /api/identity.
      const standaloneIdentity = createApplicationIdentityClient({ fetch: mockFetch });
      await standaloneIdentity.account();
      expect(requestedUrls).toEqual(['/api/identity/session', '/api/identity/account']);
    } finally {
      vi.unstubAllGlobals();
      configureDefaultApplicationBrowserRuntime({ baseUrl: previous });
    }
  });

  it('allows signed internal HTTP query admissions under hideInternalIds while keeping raw internal IDs 404 for public and forged requests', async () => {
    const admissionSecret = 'fedcba9876543210fedcba9876543210';
    const audience = 'gateway.public-reads';
    const internalId = 'CatalogVariant.detail';
    const opaqueSlug = opaqueApplicationQuerySlug(internalId);
    const allowedOperations = ['archimancy://http/member-api/operations/quick-add'];

    const application = app('neutral-internal-query-admission', {
      namespace: 'neutral-internal-query-admission',
      publicRoutes: { basePath: '/api', hideFrameworkRoutes: true, opaqueQuerySlugs: true },
    });
    const itemsTable = makeItemsTable('neutral_internal_query_items');
    const database = application.database.postgres('main', { schema: { items: itemsTable } });
    const Item = application.model(itemsTable, { name: 'CatalogVariant', database });
    const detailQuery = application.query(internalId, {
      input: type({ id: 'string' }),
      output: type({ id: 'string', label: 'string' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async ({ input }) => ({ id: input.id, label: 'Verified Item' }),
    }).public({ anonymous: true });

    const queryGateway = createApplicationQueryGateway<Request>({
      cursorSecret: testCursorSecret,
      authenticate: async (request, query, input) => {
        const http = await verifyApplicationHttpQueryAdmission({
          request,
          admissionSecret,
          audience,
          query: query.id,
          input,
          allowedOperations,
        });
        if (http && 'principal' in http) {
          return {
            principal: http.principal,
            admittedContext: { values: {}, digestSecret: testCursorSecret },
          };
        }
        return {
          principal: testApplicationAdmission('reader-1').principal,
          admittedContext: { values: {}, digestSecret: testCursorSecret },
        };
      },
      context: () => fakeRelationalContext(),
      queries: [detailQuery],
    });

    const handler = createApplicationQueryGatewayHttpHandler(queryGateway, {
      basePath: '__archimancy/v1/queries',
      routeAliases: { [opaqueSlug]: internalId },
      hideInternalIds: true,
      wireProtocol: 'neutral',
      allowInternalIdRequest: async (request, requestedQuery, input) => {
        if (!request.headers.has('x-archimancy-http-query')) return false;
        try {
          const verified = await verifyApplicationHttpQueryAdmission({
            request,
            admissionSecret,
            audience,
            query: requestedQuery,
            input,
            allowedOperations,
          });
          return Boolean(verified);
        } catch {
          return false;
        }
      },
    });

    // 1. Public request using raw internal ID returns 404.
    const publicRaw = await handler(new Request(
      `http://gateway.local/__archimancy/v1/queries/${encodeURIComponent(internalId)}/snapshot`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: { id: 'v1' } }) },
    ));
    expect(publicRaw.status).toBe(404);

    // 2. Forged x-archimancy-http-query header using raw internal ID also returns 404 (no oracle).
    const forgedRaw = await handler(new Request(
      `http://gateway.local/__archimancy/v1/queries/${encodeURIComponent(internalId)}/snapshot`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-archimancy-http-query': 'forged.invalid.token' },
        body: JSON.stringify({ input: { id: 'v1' } }),
      },
    ));
    expect(forgedRaw.status).toBe(404);

    // 3. Valid signed internal HTTP query runtime request succeeds even with hideInternalIds + neutral wireProtocol.
    const httpQueryRuntime = createApplicationHttpQueryRuntime({
      admissionSecret,
      fetch: (input, init) => handler(new Request(input, init)),
      queries: [{
        id: internalId,
        audience,
        endpoint: `http://gateway.local/__archimancy/v1/queries/${encodeURIComponent(internalId)}/snapshot`,
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        outputSchema: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'] },
        timeoutMs: 5_000,
        maxResultBytes: 64 * 1024,
      }],
    });
    const principal = testApplicationPrincipal('user-1');
    const admissionContext = createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: {} },
      operation: { id: allowedOperations[0]!, transport: 'http' },
      correlationId: 'corr-1',
    });
    const snapshot = await httpQueryRuntime.snapshot(internalId, { id: 'v1' }, admissionContext);
    expect(snapshot.protocol).toBe('query/v1');
    expect(snapshot.query).toBe(internalId);
    expect(snapshot.value).toEqual({ id: 'v1', label: 'Verified Item' });
  });
});
