import {
  ApplicationCommandClient,
  type ApplicationOperationRuntime,
  ApplicationQueryClient,
  createHttpApplicationCommandTransport,
  createHttpApplicationQueryTransport,
  createHttpApplicationRuntimeTransport,
} from '@archimancy/client';
import {
  type ArchimancyServerRequestRuntime,
  runWithArchimancyServerRequest,
} from './index.js';

export interface ArchimancyFetchGateway {
  handle(request: Request): Promise<Response> | Response;
}

export type ArchimancyFetchApplicationTarget =
  | ArchimancyFetchGateway
  | ((request: Request) => Promise<Response> | Response)
  | {
      readonly gateway: ArchimancyFetchGateway;
    }
  | {
      readonly fetch: (request: Request) => Promise<Response> | Response;
    };

export interface AdmitFetchRequestOptions {
  /** Base path where Archimancy operations are mounted (defaults to `/__archimancy/v1`). */
  readonly basePath?: string;
}

export interface AdmittedArchimancyFetchContext {
  readonly request: Request;
  readonly runtime: ArchimancyServerRequestRuntime;
  readonly fetch: typeof globalThis.fetch;
  readonly queryClient: ApplicationQueryClient;
  readonly commandClient: ApplicationCommandClient;
  readonly runtimeClient: ApplicationOperationRuntime;
  /** Forwards a raw Web Fetch Request directly into the admitted gateway. */
  handle(request?: Request): Promise<Response>;
  /** Executes `handler` inside `runWithArchimancyServerRequest(runtime, handler)`. */
  run<TResult>(handler: () => TResult): TResult;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function resolveFetchGateway(target: ArchimancyFetchApplicationTarget | null | undefined): ArchimancyFetchGateway {
  if (!target) {
    throw new Error(
      'ARCHIMANCY_FETCH_ADMISSION_TARGET_REQUIRED: admitFetchRequest requires a gateway ({ handle(req) }), fetch handler function, or application host exposing .gateway or .fetch.',
    );
  }
  if (typeof target === 'function') {
    return { handle: target };
  }
  if ('handle' in target && typeof target.handle === 'function') {
    return target;
  }
  if ('gateway' in target && target.gateway && typeof target.gateway.handle === 'function') {
    return target.gateway;
  }
  if ('fetch' in target && typeof target.fetch === 'function') {
    const fetchHandler = target.fetch;
    return { handle: (request) => fetchHandler(request) };
  }
  throw new Error(
    'ARCHIMANCY_FETCH_ADMISSION_TARGET_REQUIRED: admitFetchRequest could not resolve a Web Fetch gateway from the supplied application target.',
  );
}

function createGatewayFetch(gateway: ArchimancyFetchGateway, sourceRequest: Request): typeof globalThis.fetch {
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const outbound = new Request(input, init);
    const headers = new Headers();
    for (const [name, value] of sourceRequest.headers.entries()) {
      if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) {
        headers.append(name, value);
      }
    }
    for (const [name, value] of outbound.headers.entries()) {
      if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) {
        headers.set(name, value);
      }
    }
    return gateway.handle(new Request(outbound, { headers }));
  };
  const preconnect = Reflect.get(globalThis.fetch, 'preconnect');
  // typecast: preserves Node 22 / Fetch API compatibility without requiring optional preconnect when absent
  return Object.assign(
    send,
    typeof preconnect === 'function' ? { preconnect: preconnect.bind(globalThis.fetch) } : {},
  ) as typeof globalThis.fetch;
}

/**
 * Shared framework-neutral Web Fetch admission helper. Adapts an incoming
 * standard `Request` into an authenticated, in-process
 * `ArchimancyServerRequestRuntime` (`queryClient`, `commandClient`,
 * `runtimeClient`, request-scoped `fetch`) without round-tripping through
 * public ingress or leaking hop-by-hop headers.
 */
export function admitFetchRequest(
  application: ArchimancyFetchApplicationTarget,
  request: Request,
  options: AdmitFetchRequestOptions = {},
): AdmittedArchimancyFetchContext {
  if (!(request instanceof Request)) {
    throw new TypeError('ARCHIMANCY_FETCH_ADMISSION_REQUEST_INVALID: admitFetchRequest requires a standard Web Fetch Request.');
  }
  const gateway = resolveFetchGateway(application);
  const basePath = options.basePath ?? '/__archimancy/v1';
  const baseUrl = new URL(basePath, request.url).href;
  const scopedFetch = createGatewayFetch(gateway, request);
  const queryClient = new ApplicationQueryClient(
    createHttpApplicationQueryTransport({ baseUrl, fetch: scopedFetch }),
  );
  const commandClient = new ApplicationCommandClient(
    createHttpApplicationCommandTransport({ baseUrl, fetch: scopedFetch }),
  );
  const runtimeClient = createHttpApplicationRuntimeTransport({
    baseUrl,
    fetch: scopedFetch,
  });
  const runtime: ArchimancyServerRequestRuntime = Object.freeze({
    request,
    fetch: scopedFetch,
    queryClient,
    commandClient,
    runtimeClient,
  });
  return Object.freeze({
    request,
    runtime,
    fetch: scopedFetch,
    queryClient,
    commandClient,
    runtimeClient,
    handle: async (targetRequest?: Request) => gateway.handle(targetRequest ?? request),
    run: <TResult>(handler: () => TResult): TResult => runWithArchimancyServerRequest(runtime, handler),
  });
}
