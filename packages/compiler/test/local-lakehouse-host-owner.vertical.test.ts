// typecast-file-boundary: Emitted module exports and VM lifecycle fixtures are erased JavaScript; real public graph, host handler, HTTP and DuckDB remain exercised.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { ApplicationDuckDbLakehouseLeaseError, createDuckDbApplicationLakehouseRuntime } from '@archimancy/runtime-duckdb';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedEsmGlobalDefinitions, generatedNodeRuntimeMainFields, generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { nativeRuntimePackagePlugin } from '../src/pipeline/runtime-entrypoint.js';
import { localLakehouseHostFixture } from './fixtures/local-lakehouse-host.js';

let root = '', fixture: ReturnType<typeof localLakehouseHostFixture>;
let artifact: Awaited<ReturnType<typeof emitGeneratedApplicationLakehousePublishers>>[number];
let publisherSource = '', hostSource = '', manifestPath = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neutral-lakehouse-host-owner-'));
  fixture = localLakehouseHostFixture(join(root, 'dataset'));
  if (!fixture.host) throw new Error('Missing genuine selected host');
  const [emitted] = await emitGeneratedApplicationLakehousePublishers({ graph: fixture.graph, outDir: join(root, 'publisher'),
    entrypoint: import.meta.filename, executionTarget: 'local' });
  if (!emitted) throw new Error('Missing genuine publisher'); artifact = emitted;
  publisherSource = await readFile(join(dirname(emitted.localSourcePath), 'publisher.local.generated.ts'), 'utf8');
  const modules = generatedApplicationFetchGatewayModules(fixture.graph, { executionTarget: 'local', nativeCredentialArtifact: null });
  if (!modules) throw new Error('Missing genuine host modules');
  hostSource = modules.files['gateway.generated.ts'] ?? '';
  manifestPath = join(root, 'bundle.json');
  // Labelled bundle-reader handoff: all executable bytes/metadata originate in
  // the real emitter. This header is not compiler/API operation authority.
  await writeFile(manifestPath, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol,
    lakehousePublishers: [{ name: emitted.name, nodeId: emitted.publicationId, source: emitted.sourcePath, digest: emitted.digest,
      localSource: emitted.localSourcePath, localDigest: emitted.localDigest, localReadiness: emitted.localReadiness,
      executionNodeIds: [emitted.publicationId], databaseConsumerNodeIds: emitted.databaseConsumerNodeIds,
      eventConsumer: emitted.eventConsumer, frameworkCredentials: emitted.frameworkCredentials,
      localFrameworkCredentials: emitted.localFrameworkCredentials, localRuntimeEndpoints: emitted.localRuntimeEndpoints,
      localRequiredNativeEnvironment: emitted.localRequiredNativeEnvironment }] } }));
}, 60_000);
afterAll(async () => { vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }); });

it('emits an endpoint-only Local publisher with exact target-selected credentials and registered readers', async () => {
  if (!fixture.host) throw new Error('Missing host');
  const endpoint = applicationRuntimeEndpointEnvironmentName(fixture.host.id);
  expect(publisherSource).not.toContain('DuckDb'); expect(publisherSource).not.toContain('@duckdb/');
  expect(publisherSource).not.toContain('createTransform'); expect(publisherSource).not.toContain('installApplicationLakehousePublicationRuntimeResolver');
  expect(artifact.localRuntimeEndpoints).toEqual([{ nodeId: fixture.host.id, environmentName: endpoint }]);
  expect(artifact.localFrameworkCredentials).toEqual([{ kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' }]);
  expect(artifact.localRequiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers',
    environmentNames: [endpoint, 'ARCHIMANCY_HEALTH_PORT', 'ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'ARCHIMANCY_NATS_SERVERS',
      'ARCHIMANCY_NATS_STREAM', 'ARCHIMANCY_NATS_SUBJECT_PREFIX'].sort() });
  const emittedManifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
  expect(emittedManifest.spec.localRuntime).toMatchObject({ source: artifact.localSourcePath, digest: artifact.localDigest,
    publicationOwner: { kind: 'application-host', nodeId: fixture.host.id }, frameworkCredentials: artifact.localFrameworkCredentials,
    runtimeEndpoints: artifact.localRuntimeEndpoints, requiredNativeEnvironment: artifact.localRequiredNativeEnvironment });
  const [local] = await readLocalRuntimeArtifacts(manifestPath, root, 'local');
  const [cloud] = await readLocalRuntimeArtifacts(manifestPath, root, 'kubernetes');
  expect(local?.frameworkCredentials).toEqual(artifact.localFrameworkCredentials);
  expect(local?.runtimeEndpoints).toEqual(artifact.localRuntimeEndpoints);
  expect(local?.requiredNativeEnvironment).toEqual(artifact.localRequiredNativeEnvironment);
  expect(cloud?.frameworkCredentials).toEqual(artifact.frameworkCredentials);
  expect(cloud?.runtimeEndpoints).toBeUndefined();
});

it('selects explicit empty Local metadata over common values and preserves legacy absent-field fallback', async () => {
  const packet = JSON.parse(await readFile(manifestPath, 'utf8'));
  const entry = packet.spec.lakehousePublishers[0];
  // Negative/compatibility metadata controls reuse genuine emitted bytes; they
  // do not claim a runnable forwarder after intentionally removing its readers.
  entry.runtimeEndpoints = artifact.localRuntimeEndpoints;
  entry.localFrameworkCredentials = []; entry.localRuntimeEndpoints = [];
  const path = join(root, 'explicit-empty.json'); await writeFile(path, JSON.stringify(packet));
  const [empty] = await readLocalRuntimeArtifacts(path, root, 'local');
  expect(empty?.frameworkCredentials ?? []).toEqual([]); expect(empty?.runtimeEndpoints ?? []).toEqual([]);
  delete entry.localFrameworkCredentials; delete entry.localRuntimeEndpoints;
  await writeFile(path, JSON.stringify(packet));
  const [legacy] = await readLocalRuntimeArtifacts(path, root, 'local');
  expect(legacy?.frameworkCredentials).toEqual(artifact.frameworkCredentials);
  expect(legacy?.runtimeEndpoints).toEqual(artifact.localRuntimeEndpoints);
  delete entry.localSource; delete entry.localDigest; delete entry.localReadiness;
  await writeFile(path, JSON.stringify(packet));
  await expect(readLocalRuntimeArtifacts(path, root, 'local')).rejects.toThrow('LOCAL_RUNTIME_METADATA_SOURCE_MISSING');
});

it('lowers a startup edge from the exact host to its publisher with no reverse dependency', async () => {
  if (!fixture.host) throw new Error('Missing host');
  const [publisher] = await readLocalRuntimeArtifacts(manifestPath, root, 'local');
  if (!publisher) throw new Error('Missing real publisher handoff');
  const hostFile = join(root, 'neutral-host.mjs'); await writeFile(hostFile, 'export const neutral = true;');
  const host: ApplicationRuntimeArtifact = { name: 'neutral-host', nodeId: fixture.host.id, role: 'http', source: hostFile,
    digest: `sha256:${createHash('sha256').update(await readFile(hostFile)).digest('hex')}`, executionNodeIds: [],
    databaseConsumerNodeIds: [], readiness: { path: '/__archimancy/v1/readyz', port: 24553 } };
  // The host entrypoint is inert for this lowerer-only edge control. Runtime
  // ownership/request handling are exercised with the real generated host below.
  const { graph, plan, requirements, requirementsDigest } = fixture;
  const workloads = compileLocalRuntimeWorkloadContributions({ graph, plan, requirements, requirementsDigest,
    artifacts: [host, publisher], executable: process.execPath, cwd: root,
    ports: [{ artifactId: applicationRuntimeArtifactId(host), port: 24553 }, { artifactId: applicationRuntimeArtifactId(publisher), port: 24554 }] });
  const hostId = `runtime:${applicationRuntimeArtifactId(host)}`, publisherId = `runtime:${applicationRuntimeArtifactId(publisher)}`;
  expect(workloads.contribution.edges).toContainEqual({ from: hostId, to: publisherId, relationship: 'requiresReady' });
  expect(workloads.contribution.edges).not.toContainEqual({ from: publisherId, to: hostId, relationship: 'requiresReady' });
});

it('retains the standalone Local owner when no managed host exists', async () => {
  const standalone = localLakehouseHostFixture(join(root, 'standalone'), false);
  const [emitted] = await emitGeneratedApplicationLakehousePublishers({ graph: standalone.graph, outDir: join(root, 'standalone-publisher'),
    entrypoint: import.meta.filename, executionTarget: 'local' });
  if (!emitted) throw new Error('Missing standalone publisher');
  const source = await readFile(join(dirname(emitted.localSourcePath), 'publisher.local.generated.ts'), 'utf8');
  expect(source).toContain('createDuckDbApplicationLakehouseRuntime'); expect(source).toContain('createTransform');
  expect(emitted.localRuntimeEndpoints).toEqual([]); expect(emitted.localRequiredNativeEnvironment).toBeUndefined();
  expect(emitted.localFrameworkCredentials).toContainEqual({ kind: 'cursor', environmentName: 'NEUTRAL_HISTORY_CURSOR_SECRET' });
}, 60_000);

function deferred<T>() { let resolve: (value: T) => void = () => { throw new Error('Uninitialized deferred'); };
  const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function forwarder(fetcher: (input: string | URL | Request, options?: RequestInit) => Promise<Response> = fetch,
  listenerFailure?: Error, ownerEndpoint = 'http://127.0.0.1:24553') {
  if (!fixture.host) throw new Error('Missing host');
  const closed = deferred<void>(), signals = new Map<string, () => void>(), events = new Map<string, (...args: unknown[]) => void>();
  let binding: { execute: (envelope: object) => Promise<void> } | undefined;
  const drain = vi.fn(async () => { closed.resolve(); });
  const consumer = vi.fn(async (options: { bindings: { execute: (envelope: object) => Promise<void> }[] }) => {
    binding = options.bindings[0]; return { drain, closed: closed.promise };
  });
  const health = { once: vi.fn((name: string, callback: (...args: unknown[]) => void) => { events.set(name, callback); }),
    listen: vi.fn((_port: number, _host: string, callback: () => void) => {
      if (listenerFailure) events.get('error')?.(listenerFailure); else callback();
    }), close: vi.fn((callback: (cause?: unknown) => void) => { callback(); }), closeAllConnections: vi.fn() };
  const completion: Promise<void> = runInNewContext(`(async () => { ${publisherSource.replace(/^import [^\n]*;\r?\n/gmu, '')} })()`, {
    Buffer, URL, AbortController, AbortSignal, fetch: fetcher, console: { log: () => {} },
    process: { env: { ARCHIMANCY_HEALTH_PORT: '24554', ARCHIMANCY_NATS_SERVERS: '["nats://127.0.0.1:24552"]',
      ARCHIMANCY_NATS_STREAM: 'NEUTRAL', ARCHIMANCY_NATS_SUBJECT_PREFIX: 'neutral', ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'neutral-owner-secret',
      [applicationRuntimeEndpointEnvironmentName(fixture.host.id)]: ownerEndpoint },
    once: (name: string, callback: () => void) => { signals.set(name, callback); } },
    createServer: () => health, startJetStreamEventConsumer: consumer,
  });
  void completion.catch(() => {});
  return { consumer, drain, health, completion, bind: async () => {
    await vi.waitFor(() => expect(health.listen).toHaveBeenCalled());
    if (!binding) throw new Error('Missing actual generated binding'); return binding;
  }, stop: async () => { signals.get('SIGTERM')?.(); await completion; } };
}

it('waits for accepted receipt before finishing delivery and drains after actual emitted listener-startup failure', async () => {
  const receipt = deferred<Response>();
  const f = forwarder(vi.fn(async () => receipt.promise));
  try {
    const binding = await f.bind(); let acknowledged = false;
    const pending = binding.execute({ id: 'neutral:one' }).then(() => { acknowledged = true; });
    await Promise.resolve(); expect(acknowledged).toBe(false);
    receipt.resolve(Response.json({ accepted: true, snapshots: ['snapshot:one'] }, { status: 202 }));
    await pending; expect(acknowledged).toBe(true);
  } finally { await f.stop(); }
  const cause = new Error('NEUTRAL_LISTENER_STARTUP_FAILURE'), failed = forwarder(fetch, cause);
  await expect(failed.completion).rejects.toBe(cause); expect(failed.drain).toHaveBeenCalledOnce();
});

it('refuses a missing exact owner endpoint before starting any broker consumer', async () => {
  const f = forwarder(fetch, undefined, '');
  await expect(f.completion).rejects.toThrow('Missing required environment variable');
  expect(f.consumer).not.toHaveBeenCalled(); expect(f.health.listen).not.toHaveBeenCalled();
});

it.each(['http://remote.invalid:8080', 'https://127.0.0.1.remote.invalid', 'http://localhost:8080', 'http://user:pass@127.0.0.1:8080', 'file:///neutral'])('refuses non-issued Local owner endpoint %s before any broker or credential transport', async endpoint => {
  const fetcher = vi.fn(fetch), f = forwarder(fetcher, undefined, endpoint);
  await expect(f.completion).rejects.toThrow('LOCAL_LAKEHOUSE_OWNER_ENDPOINT_INVALID');
  expect(f.consumer).not.toHaveBeenCalled(); expect(f.health.listen).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

it.each(['http://127.0.0.1:24553', 'http://[::1]:24553'])('accepts literal issued loopback owner %s', async endpoint => {
  const f = forwarder(vi.fn(async () => Response.json({ accepted: true, snapshots: ['one'] }, { status: 202 })), undefined, endpoint);
  try { await (await f.bind()).execute({ id: 'one' }); } finally { await f.stop(); }
});

it.each([200, 403, 500])('does not accept HTTP %s as broker delivery completion', async status => {
  const f = forwarder(vi.fn(async () => Response.json({ accepted: true, snapshots: ['one'] }, { status })));
  try { await expect((await f.bind()).execute({ id: 'one' })).rejects.toThrow('LOCAL_LAKEHOUSE_PUBLICATION_NOT_ACCEPTED'); }
  finally { await f.stop(); }
});

it.each(['false', 'empty', 'large'])('refuses %s receipt and uses one bounded 30s attempt', async mode => {
  const fetcher = vi.fn(async (_input: string | URL | Request, _options?: RequestInit) => new Response(mode === 'large' ? 'x'.repeat(65537)
    : JSON.stringify({ accepted: mode !== 'false', snapshots: mode === 'empty' ? [] : ['one'] }), { status: 202 }));
  const f = forwarder(fetcher);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    await expect((await f.bind()).execute({ id: 'one' })).rejects.toThrow('LOCAL_LAKEHOUSE_PUBLICATION_RECEIPT_INVALID');
    expect(timeout).toHaveBeenCalledWith(30000); expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
  } finally { await f.stop(); timeout.mockRestore(); }
});

it('executes publication through the real generated HTTP host and queries the same sole DuckDB owner', async () => {
  const modules = generatedApplicationFetchGatewayModules(fixture.graph, { executionTarget: 'local', nativeCredentialArtifact: null });
  if (!modules) throw new Error('Missing genuine host');
  const directory = join(root, 'host-module'); await mkdir(directory, { recursive: true });
  for (const [name, text] of Object.entries(modules.files)) await writeFile(join(directory, name), text);
  const entrypoint = join(directory, 'gateway.generated.ts');
  await writeFile(entrypoint, `${hostSource}\nexport const sharedOwnerCount = localLakehouseRuntimes.size;\nexport function sharedQuery(request) { return localLakehouseQueryRuntime.query(request); }\n`);
  const source = join(directory, 'gateway.mjs');
  await build({ entryPoints: [entrypoint], outfile: source, bundle: true, format: 'esm', platform: 'node', target: 'node22',
    mainFields: generatedNodeRuntimeMainFields(), define: generatedEsmGlobalDefinitions(), nodePaths: [...generatedRuntimeNodePaths()],
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    plugins: [nativeRuntimePackagePlugin('local'), archimancyWorkspaceSourcePlugin()] });
  vi.stubEnv('NEUTRAL_HISTORY_CURSOR_SECRET', 'neutral-cursor-key'.repeat(3)); vi.stubEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'neutral-owner-secret');
  // static-import-exception: Execute the freshly emitted fixture bytes after bundling; a static import cannot address this temporary generated module.
  const host = await import(pathToFileURL(source).href);
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const result: Response = await host.handleArchimancyRequest(new Request(`http://neutral.invalid${request.url}`,
      { method: request.method ?? 'GET', headers: { authorization: request.headers.authorization ?? '', 'content-type': 'application/json' },
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
    response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture-owned HTTP address');
  const endpoint = `http://127.0.0.1:${address.port}`, f = forwarder(fetch, undefined, endpoint);
  try {
    expect(host.sharedOwnerCount).toBe(1);
    const envelope = { id: 'neutral:event:one', contract: fixture.publication.graphNode.sourceContract,
      recordedAt: '2026-10-12T00:00:00.000Z', payload: { id: 'one', value: 4 } };
    const binding = await f.bind(); await binding.execute(envelope); await binding.execute(envelope);
    const rows = await host.sharedQuery({ dataset: fixture.History, page: { size: 10 }, principalScope: 'neutral' });
    expect(rows.rows).toEqual([{ id: 'one', value: 4 }]);
    const unauthorized = await fetch(`${endpoint}/__archimancy/v1/internal/lakehouse/events`,
      { method: 'POST', body: JSON.stringify(envelope), headers: { authorization: 'Bearer wrong' } });
    expect(unauthorized.status).toBe(403);
    await expect(binding.execute({ ...envelope, contract: { name: 'unknown.event', version: 'v1' } })).rejects.toThrow('NOT_ACCEPTED');
    await expect(createDuckDbApplicationLakehouseRuntime({ root: join(root, 'dataset'), datasetId: 'history', schemaRevision: 'v1',
      schema: fixture.rowSchema, cursorKey: 'neutral-cursor-key'.repeat(3) })).rejects.toBeInstanceOf(ApplicationDuckDbLakehouseLeaseError);
  } finally {
    await f.stop(); await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await host.closeArchimancyGateway(); vi.unstubAllEnvs();
  }
  // Actual generated shutdown must release the single-owner lease, preserving
  // the published authority/data rather than merely returning from a disposer.
  const restored = await createDuckDbApplicationLakehouseRuntime({ root: join(root, 'dataset'), datasetId: 'history', schemaRevision: 'v1',
    schema: fixture.rowSchema, cursorKey: 'neutral-cursor-key'.repeat(3), maximumObjectsPerSnapshot: 7, retainedSnapshots: 3 });
  try {
    expect((await restored.query({ dataset: fixture.History, page: { size: 10 }, principalScope: 'neutral' })).rows)
      .toEqual([{ id: 'one', value: 4 }]);
  } finally { await restored.close(); }
}, 60_000);

it('does not replay a publication envelope through a real HTTP redirect', async () => {
  let redirected = 0;
  const server = createServer((request, response) => {
    if (request.url === '/redirect-target') { redirected += 1; response.writeHead(202).end(); }
    else response.writeHead(307, { location: '/redirect-target' }).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing redirect fixture listener');
  const f = forwarder(fetch, undefined, `http://127.0.0.1:${address.port}`);
  try {
    await expect((await f.bind()).execute({ id: 'neutral-redirect' })).rejects.toThrow();
    expect(redirected).toBe(0);
  } finally {
    await f.stop(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('keeps relative lakehouse roots lazy at import and routes state under ARCHIMANCY_LAKEHOUSE_STATE_ROOT instead of cwd', async () => {
  const relativeFixture = localLakehouseHostFixture('.archimancy/state/lakehouse/history');
  const modules = generatedApplicationFetchGatewayModules(relativeFixture.graph, { executionTarget: 'local', nativeCredentialArtifact: null });
  if (!modules) throw new Error('Missing genuine host modules');
  const generationDir = await mkdtemp(join(root, 'immutable-generation-'));
  const stateRoot = join(root, 'runtime-state-lakehouse');
  for (const [name, text] of Object.entries(modules.files)) await writeFile(join(generationDir, name), text);
  const entrypoint = join(generationDir, 'gateway.generated.ts');
  await writeFile(entrypoint, `${modules.files['gateway.generated.ts']}\nexport const sharedOwnerCount = localLakehouseRuntimes.size;\nexport function sharedQuery(request) { return localLakehouseQueryRuntime.query(request); }\n`);
  const source = join(generationDir, 'gateway.mjs');
  await build({ entryPoints: [entrypoint], outfile: source, bundle: true, format: 'esm', platform: 'node', target: 'node22',
    mainFields: generatedNodeRuntimeMainFields(), define: generatedEsmGlobalDefinitions(), nodePaths: [...generatedRuntimeNodePaths()],
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    plugins: [nativeRuntimePackagePlugin('local'), archimancyWorkspaceSourcePlugin()] });
  const beforeEntries = (await readdir(generationDir)).sort();
  const previousCwd = process.cwd();
  vi.stubEnv('NEUTRAL_HISTORY_CURSOR_SECRET', 'neutral-cursor-key'.repeat(3));
  vi.stubEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'neutral-owner-secret');
  vi.stubEnv('ARCHIMANCY_LAKEHOUSE_STATE_ROOT', stateRoot);
  let host: { sharedOwnerCount: number; sharedQuery: (request: unknown) => Promise<{ rows: unknown[] }>; executeApplicationLakehouseEvent: (envelope: unknown) => Promise<unknown>; closeArchimancyGateway: () => Promise<void> } | undefined;
  try {
    process.chdir(generationDir);
    // static-import-exception: Execute freshly bundled temporary generated module for this regression test.
    host = await import(pathToFileURL(source).href);
    expect(host?.sharedOwnerCount).toBe(1);
    // Lazy initialization creates neither generation-dir files nor state-root files at import time.
    expect((await readdir(generationDir)).sort()).toEqual(beforeEntries);
    await expect(readdir(stateRoot)).rejects.toMatchObject({ code: 'ENOENT' });

    const envelope = { id: 'neutral:event:relative-root', contract: relativeFixture.publication.graphNode.sourceContract,
      recordedAt: '2026-10-12T00:00:00.000Z', payload: { id: 'rel-1', value: 9 } };
    await host?.executeApplicationLakehouseEvent(envelope);
    const rows = await host?.sharedQuery({ dataset: relativeFixture.History, page: { size: 10 }, principalScope: 'neutral' });
    expect(rows?.rows).toEqual([{ id: 'rel-1', value: 9 }]);
    // Publishing and querying never mutates the immutable generation directory.
    expect((await readdir(generationDir)).sort()).toEqual(beforeEntries);
    expect(await readdir(join(stateRoot, 'history'))).not.toEqual([]);
  } finally {
    process.chdir(previousCwd);
    await host?.closeArchimancyGateway();
    vi.unstubAllEnvs();
  }
  const reopened = await createDuckDbApplicationLakehouseRuntime({ root: join(stateRoot, 'history'), datasetId: 'history',
    schemaRevision: 'v1', schema: relativeFixture.rowSchema, cursorKey: 'neutral-cursor-key'.repeat(3) });
  try {
    expect((await reopened.query({ dataset: relativeFixture.History, page: { size: 10 }, principalScope: 'neutral' })).rows)
      .toEqual([{ id: 'rel-1', value: 9 }]);
  } finally { await reopened.close(); }
}, 60_000);
