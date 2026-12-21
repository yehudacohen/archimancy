// typecast-file-boundary: Compiler routing test evaluates generated routing functions and fetch mocks with fixed test shapes.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { createHttpApplicationRuntimeTransport } from '@archimancy/client';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function extractFunctionSource(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start === -1) throw new Error(`Missing generated function: ${signature}`);
  const openBrace = source.indexOf('{', start);
  if (openBrace === -1) throw new Error(`Missing function body: ${signature}`);
  let depth = 0;
  for (let index = openBrace; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`Unterminated function body: ${signature}`);
}

describe('Envoy-safe runtime transport routing', () => {
  it('routes URI runtime operations via query parameter without %2F%2F in URL paths while keeping legacy path routes compatible', async () => {
    const application = app('runtime-envoy-app', { namespace: 'runtime-envoy' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'runtime-envoy-app',
      subject: 'reader',
      audience: ['runtime-envoy-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const items = pgTable('runtime_envoy_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('main', { schema: { items } });
    const Item = application.model(items, { name: 'Item', database });
    const ReadItem = Item.query(
      {
        input: type({ id: 'string' }),
        output: Item.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 1 },
      },
      function readItem(input, context) {
        return context.select(Item).where((entry) => entry.id.eq(input.id)).orderBy((entry) => entry.id.asc());
      },
    );
    application.gateway('public', {
      queries: [ReadItem],
      deployment: {
        namespace: 'runtime-envoy',
        cursorSecret: { name: 'runtime-envoy-cursor', key: 'secret' },
      },
    });
    const api = application.http('public-api');
    const echo = api.post(
      'echo',
      '/echo',
      {
        input: type({ message: 'string' }),
        output: type({ echoed: 'string' }),
      },
      async ({ input }) => ({ echoed: input.message }),
    ).public();

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected an application graph.');

    // 1. Verify generated application-fetch-gateway routes both query-parameter and legacy path formats.
    const gatewayModules = generatedApplicationFetchGatewayModules(graph, {
      executionTarget: 'kubernetes',
    });
    const gatewaySource = gatewayModules?.files['gateway.generated.ts'] ?? '';
    expect(gatewaySource).toContain('applicationGatewayRoute(url.pathname, url.searchParams)');
    const gatewayRouteFnSource = extractFunctionSource(
      gatewaySource,
      'function applicationGatewayRoute(pathname, searchParams)',
    );
    const stripPublicBasePathFnSource = extractFunctionSource(
      gatewaySource,
      'function stripPublicBasePath(pathname)',
    );
    const evaluateGatewayRoute = new Function(
      'remoteRoutes',
      'objectPublicationMounts',
      'publicGatewayBasePath',
      `${stripPublicBasePathFnSource}\n${gatewayRouteFnSource}\nreturn applicationGatewayRoute;`,
    )(new Map<string, string>(), [], '') as (pathname: string, searchParams?: URLSearchParams) => string | undefined;

    // 2. Verify generated application-http matchRoute resolves both query-parameter and legacy path formats.
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-runtime-envoy-'));
    directories.push(outDir);
    const artifacts = await emitGeneratedApplicationHttpServers({
      graph,
      outDir,
      entrypoint: import.meta.filename,
      executionTarget: 'local',
    });
    expect(artifacts).toHaveLength(1);
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Expected one generated HTTP server artifact.');

    const httpSource = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
    expect(httpSource).toContain("matchRoute(nodeRequest.method ?? '', url.pathname, url.searchParams)");
    const matchRouteFnSource = extractFunctionSource(
      httpSource,
      'function matchRoute(method, pathname, searchParams)',
    );
    class HttpFailure extends Error {
      readonly status: number;
      constructor(status: number, message: string) {
        super(message);
        this.status = status;
      }
    }
    const routes = [{ operation: { id: echo.operation.id } }];
    const evaluateHttpMatchRoute = new Function(
      'routes',
      'routeMatchers',
      'HttpFailure',
      `${matchRouteFnSource}\nreturn matchRoute;`,
    )(routes, [], HttpFailure) as (
      method: string,
      pathname: string,
      searchParams?: URLSearchParams,
    ) => { readonly route: { readonly operation: { readonly id: string } }; readonly runtimeProtocol: boolean } | undefined;

    // 3. Drive createHttpApplicationRuntimeTransport through an Envoy-emulating 307 guard
    //    into both generated gateway routing and generated HTTP route matching.
    const seenUrls: string[] = [];
    const transport = createHttpApplicationRuntimeTransport({
      baseUrl: 'https://gateway.example/__archimancy/v1',
      fetch: (async (input, init) => {
        const request = new Request(input, init);
        seenUrls.push(request.url);
        const parsed = new URL(request.url);
        // Emulate Envoy Gateway UNESCAPE_AND_REDIRECT + merge_slashes on URL paths.
        if (/%2f%2f|\/\//iu.test(parsed.pathname)) {
          return new Response(null, {
            status: 307,
            headers: { location: parsed.pathname.replace(/%2f%2f|\/\//giu, '/') },
          });
        }
        expect(evaluateGatewayRoute(parsed.pathname, parsed.searchParams)).toBe(
          `runtime:${echo.operation.id}`,
        );
        const matched = evaluateHttpMatchRoute(request.method, parsed.pathname, parsed.searchParams);
        expect(matched).toMatchObject({
          runtimeProtocol: true,
          route: { operation: { id: echo.operation.id } },
        });
        const body = (await request.json()) as { readonly input: { readonly message: string } };
        return new Response(
          JSON.stringify({
            protocol: 'archimancy.runtime/v1alpha1',
            operation: echo.operation.id,
            result: { echoed: body.input.message },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof globalThis.fetch,
    });

    await expect(
      transport.execute(echo.operation, { message: 'hello-envoy' }),
    ).resolves.toEqual({ echoed: 'hello-envoy' });

    expect(seenUrls).toHaveLength(1);
    const parsed = new URL(seenUrls[0] ?? '');
    expect(parsed.pathname).toBe('/__archimancy/v1/runtime');
    expect(parsed.pathname).not.toMatch(/%2f|\/\//iu);
    expect(parsed.searchParams.get('operation')).toBe(echo.operation.id);

    // 4. Verify objectStore.* operations route to object:* in both query and legacy formats.
    const objectQueryUrl = new URL(
      `https://gateway.example/__archimancy/v1/runtime?operation=${encodeURIComponent('objectStore.documents.createUpload')}`,
    );
    expect(evaluateGatewayRoute(objectQueryUrl.pathname, objectQueryUrl.searchParams)).toBe(
      'object:objectStore.documents.createUpload',
    );
    const objectLegacyUrl = new URL(
      'https://gateway.example/__archimancy/v1/runtime/objectStore.documents.createUpload',
    );
    expect(evaluateGatewayRoute(objectLegacyUrl.pathname, objectLegacyUrl.searchParams)).toBe(
      'object:objectStore.documents.createUpload',
    );

    // 5. Verify legacy path-encoded runtime URLs remain 100% backward-compatible on both gateway and HTTP server.
    const legacyUrl = new URL(
      `https://gateway.example/__archimancy/v1/runtime/${encodeURIComponent(echo.operation.id)}`,
    );
    expect(evaluateGatewayRoute(legacyUrl.pathname, legacyUrl.searchParams)).toBe(
      `runtime:${echo.operation.id}`,
    );
    expect(evaluateHttpMatchRoute('POST', legacyUrl.pathname, legacyUrl.searchParams)).toMatchObject({
      runtimeProtocol: true,
      route: { operation: { id: echo.operation.id } },
    });

    // 6. Verify missing operation query parameter fails closed (returns undefined -> 404).
    const emptyRuntimeUrl = new URL('https://gateway.example/__archimancy/v1/runtime');
    expect(evaluateGatewayRoute(emptyRuntimeUrl.pathname, emptyRuntimeUrl.searchParams)).toBeUndefined();
    expect(evaluateHttpMatchRoute('POST', emptyRuntimeUrl.pathname, emptyRuntimeUrl.searchParams)).toBeUndefined();
  });
});
