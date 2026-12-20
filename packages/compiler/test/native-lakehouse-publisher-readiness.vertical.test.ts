// Complete emitted source with inert consumer/storage/HTTP dependencies; no provider I/O or publication claim.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

let root = '', source = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'archimancy-native-publisher-ready-'));
  const entrypoint = new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'lakehouseProof');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const [artifact] = await emitGeneratedApplicationLakehousePublishers({ entrypoint, graph: discovered.value.graph,
    outDir: root, executionTarget: 'local' });
  if (!artifact) throw new Error('Missing genuine public publisher');
  source = await readFile(join(artifact.localSourcePath, '..', 'publisher.local.generated.ts'), 'utf8');
  expect(artifact.localReadiness.path).toBe('/ready');
  const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
  expect(manifest.spec.localRuntime).toMatchObject({ digest: artifact.localDigest, readiness: artifact.localReadiness });
  expect(source).not.toContain('/tmp/archimancy-lakehouse-publisher');
}, 60_000);
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error('Deferred resolution not initialized'); };
  let reject: (cause: unknown) => void = () => { throw new Error('Deferred rejection not initialized'); };
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture(port: string | undefined) {
  const started = deferred<void>(), closed = deferred<void>();
  const events = new Map<string, (...args: unknown[]) => void>();
  const signals = new Map<string, () => void>();
  let listenerReady: (() => void) | undefined, listenerClose: ((error?: unknown) => void) | undefined;
  let handler: ((request: { url: string }, response: unknown) => void) | undefined;
  const runtimeClose = vi.fn(async () => {}), dispose = vi.fn();
  const consumerDrain = vi.fn(async () => { closed.resolve(); });
  const consumer = vi.fn(async () => { await started.promise; return { drain: consumerDrain, closed: closed.promise }; });
  const server = {
    once: vi.fn((name: string, callback: (...args: unknown[]) => void) => { events.set(name, callback); }),
    off: vi.fn((name: string) => { events.delete(name); }),
    listen: vi.fn((_port: number, _host: string, callback: () => void) => { listenerReady = callback; }),
    close: vi.fn((callback: (error?: unknown) => void) => { listenerClose = callback; }),
    closeAllConnections: vi.fn(),
  };
  const createServer = vi.fn((callback: typeof handler) => { handler = callback; return server; });
  const env: Record<string, string> = { ARCHIMANCY_DEPLOYMENT_TARGET: 'local', ARCHIMANCY_NATS_SERVERS: '["nats://127.0.0.1:24552"]',
    ARCHIMANCY_NATS_STREAM: 'neutral-events', ARCHIMANCY_NATS_SUBJECT_PREFIX: 'neutral' };
  if (port !== undefined) env.ARCHIMANCY_HEALTH_PORT = port;
  const datasets = source.match(/const datasets = (.*);/u);
  if (!datasets?.[1]) throw new Error('Missing genuine selected dataset declarations');
  for (const dataset of JSON.parse(datasets[1])) env[dataset.cursorSecretEnvironment] = 'neutral-unit-cursor';
  const code = source.replace(/^import [^\n]*;\r?\n/gmu, '');
  if (/^import /mu.test(code)) throw new Error('Unhandled generated import');
  const completion: Promise<unknown> = runInNewContext(`(async () => { ${code} })()`, {
    process: { env, once: (name: string, callback: () => void) => { signals.set(name, callback); } },
    console: { log: () => {} }, createServer,
    normalizeSchema: () => ({ validate: () => { throw new Error('Publication is outside this readiness control'); } }),
    createTransform: () => () => { throw new Error('Transform must not execute'); },
    createPartition: () => () => { throw new Error('Partition must not execute'); },
    createDuckDbApplicationLakehouseRuntime: async () => ({ close: runtimeClose }),
    installApplicationLakehousePublicationRuntimeResolver: () => dispose,
    executeApplicationLakehousePublication: () => { throw new Error('No publication effect permitted'); },
    startJetStreamEventConsumer: consumer,
  });
  void completion.catch(() => {});
  const status = (url = '/ready') => {
    if (!handler) throw new Error('No generated listener');
    let code = 0;
    const response = { writeHead(value: number) { code = value; return response; }, end() { return response; } };
    handler({ url }, response); return code;
  };
  return { started, closed, consumer, consumerDrain, createServer, runtimeClose, dispose, server, completion, status,
    listen: () => { if (!listenerReady) throw new Error('No listener callback'); listenerReady(); },
    close: (cause?: unknown) => { if (!listenerClose) throw new Error('No close callback'); listenerClose(cause); },
    listenerError: (cause: unknown) => { const callback = events.get('error'); if (!callback) throw new Error('No listener error handler'); callback(cause); },
    signal: (name = 'SIGTERM') => { const callback = signals.get(name); if (!callback) throw new Error('Missing generated signal handler'); callback(); },
  };
}

it('becomes ready only after consumer and explicit loopback listener startup, then drains one owned lifecycle', async () => {
  const f = fixture('24551');
  await vi.waitFor(() => expect(f.consumer).toHaveBeenCalledOnce());
  expect(f.createServer).not.toHaveBeenCalled();
  f.started.resolve();
  await vi.waitFor(() => expect(f.server.listen).toHaveBeenCalledWith(24551, '127.0.0.1', expect.any(Function)));
  expect(f.status()).toBe(503); f.listen();
  await vi.waitFor(() => expect(f.status()).toBe(200));
  expect(f.status('/foreign')).toBe(404);
  f.signal(); f.signal('SIGINT');
  expect(f.status()).toBe(503);
  await vi.waitFor(() => expect(f.server.close).toHaveBeenCalledOnce());
  expect(f.consumerDrain).not.toHaveBeenCalled();
  f.close(); await f.completion;
  expect(f.server.closeAllConnections).toHaveBeenCalledOnce();
  expect(f.consumerDrain).toHaveBeenCalledOnce(); expect(f.runtimeClose).toHaveBeenCalledOnce(); expect(f.dispose).toHaveBeenCalledOnce();
});

it('does not regain Ready when its consumer closes during pending listener startup', async () => {
  const f = fixture('24551'); f.started.resolve();
  await vi.waitFor(() => expect(f.server.listen).toHaveBeenCalledOnce());
  f.closed.resolve(); f.listen();
  await vi.waitFor(() => expect(f.server.close).toHaveBeenCalledOnce());
  expect(f.status()).toBe(503); f.close(); await f.completion;
});

it.each([undefined, '', '0', '65536', '24551x'])('refuses missing or invalid explicit health port %s before storage/consumer acquisition', async port => {
  const f = fixture(port);
  await expect(f.completion).rejects.toThrow(/ARCHIMANCY_HEALTH_PORT/u);
  expect(f.consumer).not.toHaveBeenCalled(); expect(f.createServer).not.toHaveBeenCalled();
});

it('preserves bind failure and cleans the already-started consumer, runtime and resolver', async () => {
  const f = fixture('24551'); f.started.resolve();
  await vi.waitFor(() => expect(f.server.listen).toHaveBeenCalledOnce());
  const failure = new Error('neutral-bind-failure'); f.listenerError(failure);
  await vi.waitFor(() => expect(f.server.close).toHaveBeenCalledOnce());
  f.close(Object.assign(new Error('not listening'), { code: 'ERR_SERVER_NOT_RUNNING' }));
  await expect(f.completion).rejects.toBe(failure);
  expect(f.consumerDrain).toHaveBeenCalledOnce(); expect(f.runtimeClose).toHaveBeenCalledOnce(); expect(f.dispose).toHaveBeenCalledOnce();
});

it.each([undefined, null, false, new Error('neutral-close-failure')])('retains falsy or unknown cleanup failure %s while completing other cleanup', async cause => {
  const f = fixture('24551'); f.started.resolve();
  await vi.waitFor(() => expect(f.server.listen).toHaveBeenCalledOnce()); f.listen();
  await vi.waitFor(() => expect(f.status()).toBe(200));
  f.runtimeClose.mockImplementationOnce(async () => { throw cause; }); f.closed.resolve();
  await vi.waitFor(() => expect(f.server.close).toHaveBeenCalledOnce()); f.close();
  await expect(f.completion).rejects.toBe(cause); expect(f.dispose).toHaveBeenCalledOnce();
});


it.each([undefined, false, new Error('neutral-consumer-startup')])('retains consumer startup failure %s and closes its acquired runtime', async cause => {
  const f = fixture('24551');
  await vi.waitFor(() => expect(f.consumer).toHaveBeenCalledOnce()); f.started.reject(cause);
  await expect(f.completion).rejects.toBe(cause);
  expect(f.createServer).not.toHaveBeenCalled(); expect(f.runtimeClose).toHaveBeenCalledOnce(); expect(f.dispose).toHaveBeenCalledOnce();
});


it('joins listener startup on SIGTERM and never reports late readiness', async () => {
  const f = fixture('24551'); f.started.resolve();
  await vi.waitFor(() => expect(f.server.listen).toHaveBeenCalledOnce());
  f.signal(); expect(f.status()).toBe(503); expect(f.server.close).not.toHaveBeenCalled();
  f.listen(); await vi.waitFor(() => expect(f.server.close).toHaveBeenCalledOnce());
  expect(f.status()).toBe(503); f.close(); await f.completion;
  expect(f.consumerDrain).toHaveBeenCalledOnce(); expect(f.runtimeClose).toHaveBeenCalledOnce();
});
