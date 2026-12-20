// typecast-file-boundary: The local HTTP authority is an untyped transport boundary whose frames and errors are shape-checked before adapter use.
import { nodeConstantTimeTextEqual } from '@archimancy/runtime/node-integrity';
import type {
  ArchimancyResourceObjectClient,
  ArchimancyResourceWatchClient,
} from './kubernetes-gateway.js';

export interface ArchimancyLocalResourceClientOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch?: typeof globalThis.fetch;
}

export interface ArchimancyLocalResourceClients {
  readonly objects: ArchimancyResourceObjectClient;
  readonly watch: ArchimancyResourceWatchClient;
  readonly readiness: () => Promise<void>;
}

export interface ArchimancyLocalLease {
  readonly apiVersion: 'coordination.k8s.io/v1';
  readonly kind: 'Lease';
  readonly metadata: Readonly<Record<string, unknown>> & {
    readonly name: string;
    readonly namespace: string;
    readonly uid: string;
    readonly resourceVersion: string;
  };
  readonly spec?: Readonly<Record<string, unknown>>;
}

export function resolveArchimancyLocalWorkflowGatewayEndpoint(endpoint: string, encoded: string): string {
  const endpoints: unknown = JSON.parse(encoded);
  if (!localRecord(endpoints) || !Object.hasOwn(endpoints, endpoint) || typeof endpoints[endpoint] !== 'string') throw new Error('Local workflow endpoint is not admitted.');
  const destination = new URL(endpoints[endpoint]);
  if (destination.protocol !== 'http:' || destination.hostname !== '127.0.0.1' || !destination.port || destination.pathname !== '/' || destination.search || destination.hash || destination.username || destination.password) throw new Error('Local workflow endpoint must be an allocated loopback origin.');
  return destination.origin;
}

/** Local caller identity comes from supervisor-issued credentials, never a request identity claim. */
export function createArchimancyLocalWorkflowCallerAuthentication(
  credentials: readonly { readonly caller: string; readonly token: string }[],
  admittedCallers: ReadonlySet<string>,
): (token: string) => string {
  const callers = new Set<string>();
  const tokens = new Set<string>();
  const entries = credentials.map((credential) => {
    const caller = required(credential.caller, 'Workflow caller');
    const token = required(credential.token, 'Workflow caller token');
    if (!admittedCallers.has(caller) || callers.has(caller) || tokens.has(token)) {
      throw new Error('Local workflow caller credentials are ambiguous or outside the admitted caller set.');
    }
    callers.add(caller);
    tokens.add(token);
    return { caller, token };
  });
  if (entries.length !== admittedCallers.size) throw new Error('Local workflow caller credentials do not cover the admitted caller set.');
  return (token) => {
    let caller: string | undefined;
    for (const entry of entries) {
      if (nodeConstantTimeTextEqual(token, entry.token)) caller = entry.caller;
    }
    if (!caller) throw new Error('unauthorized');
    return caller;
  };
}

/** The coordination calls used by generated workflow admission, backed by local retained resources. */
export function createArchimancyLocalCoordinationClient(options: ArchimancyLocalResourceClientOptions) {
  const request = localResourceRequest(options);
  const collection = (namespace: string) => collectionPath({ group: 'coordination.k8s.io', version: 'v1', namespace: required(namespace, 'Lease namespace'), plural: 'leases' });
  const leasePath = (namespace: string, name: string) => `${collection(namespace)}/${segment(name)}`;
  return {
    async createNamespacedLease(input: { readonly namespace: string; readonly body: object }): Promise<ArchimancyLocalLease> {
      return localLease(await request('POST', collection(input.namespace), input.body));
    },
    async readNamespacedLease(input: { readonly namespace: string; readonly name: string }): Promise<ArchimancyLocalLease> {
      return localLease(await request('GET', leasePath(input.namespace, input.name)));
    },
    async replaceNamespacedLease(input: { readonly namespace: string; readonly name: string; readonly body: object }): Promise<ArchimancyLocalLease> {
      return localLease(await request('PUT', leasePath(input.namespace, input.name), input.body));
    },
    async deleteNamespacedLease(input: { readonly namespace: string; readonly name: string; readonly body: { readonly preconditions: { readonly uid: string; readonly resourceVersion?: string }; readonly apiVersion?: string; readonly kind?: string } }): Promise<void> {
      required(input.body.preconditions.uid, 'Lease deletion UID');
      await request('DELETE', leasePath(input.namespace, input.name), input.body);
    },
    async listNamespacedLease(input: { readonly namespace: string; readonly labelSelector?: string; readonly limit?: number; readonly _continue?: string }): Promise<{ readonly items: readonly ArchimancyLocalLease[]; readonly metadata: { readonly _continue?: string } }> {
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw new Error('Local lease page limit must be a positive safe integer.');
      // One cleanup request remains bounded by the local resource service's page limit.
      const page = await request('GET', withQuery(collection(input.namespace), {
        ...(input.labelSelector ? { labelSelector: input.labelSelector } : {}),
        ...(input._continue ? { _continue: input._continue } : {}),
        ...(input.limit === undefined ? {} : { limit: Math.min(input.limit, 500) }),
      }));
      if (!localRecord(page) || !Array.isArray(page.items) || !localRecord(page.metadata)) throw new Error('Malformed local lease list.');
      const cursor = page.metadata._continue;
      if (cursor !== undefined && typeof cursor !== 'string') throw new Error('Malformed local lease continuation.');
      return { items: page.items.map(localLease), metadata: { ...(cursor ? { _continue: cursor } : {}) } };
    },
  };
}

function localLease(value: unknown): ArchimancyLocalLease {
  if (!localRecord(value) || value.apiVersion !== 'coordination.k8s.io/v1' || value.kind !== 'Lease' || !localRecord(value.metadata)) throw new Error('Malformed local lease.');
  for (const key of ['name', 'namespace', 'uid', 'resourceVersion']) {
    if (typeof value.metadata[key] !== 'string' || !value.metadata[key]) throw new Error(`Malformed local lease ${key}.`);
  }
  if (value.spec !== undefined && !localRecord(value.spec)) throw new Error('Malformed local lease spec.');
  return value as unknown as ArchimancyLocalLease;
}

function localRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Connects the framework-neutral resource gateway to the local target authority. */
export function createArchimancyLocalResourceClients(
  options: ArchimancyLocalResourceClientOptions,
): ArchimancyLocalResourceClients {
  const baseUrl = requiredUrl(options.baseUrl);
  const token = required(options.token, 'Local resource authority token');
  const fetchImplementation = options.fetch ?? globalThis.fetch;
  const request = localResourceRequest(options);
  const list = (input: ResourceCoordinates & ListCoordinates): Promise<unknown> => request('GET', withQuery(collectionPath(input), input));
  const create = (input: ResourceCoordinates & { readonly body: object }): Promise<unknown> => request('POST', collectionPath(input), input.body);
  const get = (input: ResourceCoordinates & { readonly name: string }): Promise<unknown> => request('GET', `${collectionPath(input)}/${segment(input.name)}`);
  return {
    objects: {
      listNamespacedCustomObject: (input) => list(input),
      listClusterCustomObject: (input) => list(input),
      createNamespacedCustomObject: (input) => create(input),
      createClusterCustomObject: (input) => create(input),
      getNamespacedCustomObject: (input) => get(input),
      getClusterCustomObject: (input) => get(input),
    },
    watch: {
      async watch(path, query, callback, done) {
        const controller = new AbortController();
        void consumeWatch(fetchImplementation, new URL(withQuery(`/v1/watch${path}`, query), baseUrl), token, controller.signal, callback)
          .then(() => done())
          .catch((cause: unknown) => {
            if (!controller.signal.aborted) done(cause);
          });
        return controller;
      },
    },
    async readiness() {
      const response = await fetchImplementation(new URL('/healthz', baseUrl), {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw await localResourceError(response);
    },
  };
}

function localResourceRequest(options: ArchimancyLocalResourceClientOptions) {
  const baseUrl = requiredUrl(options.baseUrl);
  const token = required(options.token, 'Local resource authority token');
  const fetchImplementation = options.fetch ?? globalThis.fetch;
  const request = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const response = await fetchImplementation(new URL(path, baseUrl), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await localResourceError(response);
    return response.status === 204 ? undefined : response.json();
  };
  return request;
}

function collectionPath(input: ResourceCoordinates): string {
  const prefix = input.namespace
    ? `/v1/resources/${segment(input.group)}/${segment(input.version)}/namespaces/${segment(input.namespace)}`
    : `/v1/resources/${segment(input.group)}/${segment(input.version)}/cluster`;
  return `${prefix}/${segment(input.plural)}`;
}

interface ResourceCoordinates {
  readonly group: string;
  readonly version: string;
  readonly plural: string;
  readonly namespace?: string;
}

interface ListCoordinates {
  readonly limit?: number;
  readonly _continue?: string;
  readonly labelSelector?: string;
  readonly fieldSelector?: string;
  readonly allowWatchBookmarks?: boolean;
}

async function consumeWatch(
  fetchImplementation: typeof globalThis.fetch,
  url: URL,
  token: string,
  signal: AbortSignal,
  callback: (phase: string, object: unknown) => void,
): Promise<void> {
  const response = await fetchImplementation(url, { signal, headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw await localResourceError(response);
  if (!response.body) throw new Error('Local resource authority returned an empty watch stream.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  while (!signal.aborted) {
    const next = await reader.read();
    if (next.done) return;
    buffered += next.value;
    let boundary = buffered.indexOf('\n\n');
    while (boundary >= 0) {
      const frame = buffered.slice(0, boundary);
      buffered = buffered.slice(boundary + 2);
      const data = frame.split('\n').find((line) => line.startsWith('data:'))?.slice(5).trim();
      if (data) {
        const event = JSON.parse(data) as { readonly type?: unknown; readonly object?: unknown };
        if (typeof event.type === 'string') callback(event.type, event.object);
      }
      boundary = buffered.indexOf('\n\n');
    }
  }
}

function withQuery(path: string, input: object): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(input)) {
    if (['group', 'version', 'plural', 'namespace', 'body', 'fieldManager'].includes(name) || value === undefined) continue;
    query.set(name, String(value));
  }
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

async function localResourceError(response: Response): Promise<Error> {
  const message = await response.text().catch(() => '');
  const error = new Error(`Local resource authority HTTP ${response.status}${message ? `: ${message}` : ''}`) as Error & { code: number; response: { statusCode: number } };
  error.code = response.status;
  error.response = { statusCode: response.status };
  return error;
}

function requiredUrl(value: string): URL {
  const url = new URL(required(value, 'Local resource authority URL'));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`Local resource authority URL must use HTTP(S), received ${url.protocol}.`);
  return url;
}

function required(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} must not be empty.`);
  return normalized;
}

function segment(value: string): string {
  return encodeURIComponent(required(value, 'Resource coordinate'));
}
