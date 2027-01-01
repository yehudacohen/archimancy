// typecast-file-boundary: VM results execute checked nodes from actual emitted runtimes over inert dependencies; each health and completion result is asserted below.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApplicationSearchHistoryLossError } from '@archimancy/archimancy/search-runtime';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';

function latch() {
  let release: () => void = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function selected(source: ts.SourceFile, names: readonly string[]): string {
  const nodes = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && names.includes(declaration.name.text)));
  for (const name of names) expect(nodes.some(node => node.getText(source).includes(name))).toBe(true);
  return nodes.map(node => node.getText(source)).join('\n');
}
async function generated(kind: 'http' | 'query' | 'mixed-query' | 'search-projection' | 'agent', check: (source: ts.SourceFile) => Promise<void>) {
  const fixture = kind === 'http'
    ? 'native-local-http-workflow.ts'
    : kind === 'query'
      ? 'v06-native-query-app.ts'
      : kind === 'mixed-query'
        ? 'anonymous-intake/app.ts'
        : kind === 'search-projection'
          ? 'local-native-search-readers.ts'
          : 'v07-function-agent-app.ts';
  const entrypoint = new URL('./fixtures/' + fixture, import.meta.url).pathname;
  const exportName = kind === 'http' || kind === 'mixed-query' || kind === 'search-projection'
    ? 'composition'
    : kind === 'query'
      ? 'nativeQueryApplication'
      : 'functionAgentProof';
  const discovered = await discoverApplicationGraphWithExports(
    entrypoint,
    exportName,
    kind === 'http' || kind === 'mixed-query' || kind === 'search-projection' ? { profile: 'local' } : {},
  );
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value.graph;
  const root = await mkdtemp(join(tmpdir(), 'archimancy-startup-frontiers-'));
  try {
    const catalog = compileApplicationOperationCatalog(graph);
    const artifacts = kind === 'http' ? await emitGeneratedApplicationHttpServers({ graph, entrypoint, outDir: root, executionTarget: 'local' })
      : kind === 'query' ? await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: root })
      : kind === 'mixed-query' || kind === 'search-projection' ? await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: root, executionTarget: 'local' })
      : await emitGeneratedApplicationAgents({ graph, entrypoint, outDir: root, operationCatalog: catalog, workloadAuthority: compileApplicationWorkloadAuthority(graph, catalog) });
    const artifact = kind === 'query' || kind === 'mixed-query'
      ? artifacts.find(candidate => 'kind' in candidate && candidate.kind === 'queryGateway')
      : kind === 'search-projection'
        ? artifacts.find(candidate => 'kind' in candidate && candidate.kind === 'searchProjectionWorker')
        : artifacts[0];
    if (!artifact) throw new Error('Missing genuine emitted runtime');
    const name = kind === 'http'
      ? 'http'
      : kind === 'query' || kind === 'mixed-query'
        ? 'gateway'
        : kind === 'search-projection'
          ? 'search-projection'
          : 'agent';
    const source = ts.createSourceFile(name + '.generated.ts', await readFile(join(dirname(artifact.sourcePath), name + '.generated.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
    verifyListeningPhase(source);
    await check(source);
  } finally { await rm(root, { recursive: true, force: true }); }
}
function verifyListeningPhase(source: ts.SourceFile) {
  const entered = source.statements.find(node => ts.isTryStatement(node) && node.getText(source).includes("?.('main-module-entered')"));
  const bound = source.statements.find(node => ts.isExpressionStatement(node) && node.getText(source).startsWith("server.once('listening'"));
  const listen = source.statements.find(node => ts.isExpressionStatement(node) && node.getText(source).startsWith('server.listen('));
  if (!entered || !bound || !listen) throw new Error('Missing actual emitted module/listening observation');
  expect(entered.getStart(source)).toBeLessThan(bound.getStart(source));
  expect(bound.getStart(source)).toBeLessThan(listen.getStart(source));
  const phases: string[] = []; let listening: () => void = () => {};
  runInNewContext(entered.getText(source) + '\n' + bound.getText(source), {
    Symbol, globalThis: { [Symbol.for('archimancy.internal.startup-phase/v1')]: (phase: string) => phases.push(phase) },
    server: { once(event: string, callback: () => void) { expect(event).toBe('listening'); listening = callback; } },
  });
  expect(phases).toEqual(['main-module-entered']);
  listening(); expect(phases).toEqual(['main-module-entered', 'listener-bound']);
}
function healthHarness() {
  let handler: (request: object, response: object) => Promise<void> = async () => {};
  return {
    createServer: (callback: typeof handler) => { handler = callback; return {}; },
    async health(path: string) {
      let status = 0, body = '';
      await handler({ method: 'GET', url: path, headers: {}, once() {}, off() {}, removeListener() {} }, {
        headersSent: false, once() {}, off() {}, removeListener() {}, writeHead(value: number) { status = value; }, end(value: string) { body = value; },
      });
      return { status, body: JSON.parse(body) };
    },
    async request(method: string, path: string) {
      let status = 0, body = '';
      await handler({ method, url: path, headers: {}, once() {}, off() {}, removeListener() {} }, {
        headersSent: false, once() {}, off() {}, removeListener() {}, writeHead(value: number) { status = value; }, end(value: string) { body = value; },
      });
      return { status, body: JSON.parse(body) };
    },
  };
}

it('actual HTTP initialization reports the held authority frontier then the held workflow frontier', async () => generated('http', async source => {
  const authority = latch(), workflow = latch();
  const health = healthHarness();
  const runtime = runInNewContext(selected(source, ['ready', 'stopping', 'initializationError', 'degradedWorkflowGateways', 'degradedDependencyError', 'startupDependency', 'startupTarget', 'workflowGatewayRecoveryTimer', 'server', 'initialize']) + '\n({ initialize })', {
    createServer: health.createServer, URL, AbortSignal, setTimeout, console, process: { env: {} },
    operationAuthority: { preparationPhase: 'catalog-stage', prepare: () => authority.promise }, workflowGateways: ['inert'], workflowGatewayRequest: () => workflow.promise,
  });
  const initializing = runtime.initialize();
  expect(await health.health('/readyz')).toMatchObject({ status: 503, body: { startupDependency: 'operation-authority', operationAuthorityPhase: 'catalog-stage' } });
  authority.release(); await Promise.resolve(); await Promise.resolve();
  expect(await health.health('/readyz')).toMatchObject({ status: 503, body: { startupDependency: 'workflow-gateways' } });
  workflow.release(); await initializing;
  expect(await health.health('/readyz')).toMatchObject({ status: 200, body: { ready: true, degraded: false, startupDependency: 'ready' } });
}), 60_000);

it('HTTP workload stays ready (200 degraded) and serves unaffected routes when a sibling workflow-gateway returns ECONNREFUSED or 503, recovers automatically when sibling heals, and keeps strict opt-in fail-closed', async () => generated('http', async source => {
  const econnrefused = Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect', port: 8002 }) });
  const health = healthHarness();
  let siblingDown = true;
  let recoveryTick: (() => void) | undefined;
  let recoveryCleared = false;
  const runtime = runInNewContext(selected(source, ['ready', 'stopping', 'initializationError', 'degradedWorkflowGateways', 'degradedDependencyError', 'startupDependency', 'startupTarget', 'workflowGatewayRecoveryTimer', 'boundedStartupCause', 'server', 'initialize']) + '\n({ initialize })', {
    createServer: health.createServer, URL, AbortSignal, AbortController, Request, Headers, setTimeout, console, process: { env: {} },
    setInterval: (callback: () => void) => { recoveryTick = callback; return { unref() {} }; },
    clearInterval: () => { recoveryCleared = true; },
    httpShutdownController: new AbortController(),
    WebhookVerificationResponse: class {},
    httpAuthPhaseScope: new AsyncLocalStorage(),
    operationAuthority: { preparationPhase: 'ready', prepare: async () => undefined },
    workflowGateways: ['http://sibling-worker.neutral.svc.cluster.local:8002', 'http://other-worker.neutral.svc.cluster.local:8003'],
    workflowGatewayRequest: async (endpoint: string) => {
      if (!siblingDown) return { ok: true };
      if (endpoint.includes('8002')) throw econnrefused;
      throw new Error('Workflow gateway readiness failed with HTTP 503.');
    },
    matchRoute: (method: string, path: string) => (method === 'GET' && path === '/unaffected'
      ? {
          runtimeProtocol: false,
          params: {},
          route: { id: 'unaffected', operation: { id: 'unaffected' } },
        }
      : undefined),
    invokeRoute: async () => ({ ok: true, served: 'unaffected' }),
    observeWebhookFailure: async () => undefined,
  });

  await runtime.initialize();
  const readiness = await health.health('/readyz');
  expect(readiness.status).toBe(200);
  expect(readiness.body).toMatchObject({
    live: true,
    ready: true,
    degraded: true,
    startupDependency: 'ready',
  });
  expect(readiness.body.degradedWorkflowGateways).toEqual([
    expect.objectContaining({
      target: 'sibling-worker.neutral.svc.cluster.local:8002/readyz',
      cause: expect.objectContaining({ code: 'ECONNREFUSED' }),
    }),
    expect.objectContaining({
      target: 'other-worker.neutral.svc.cluster.local:8003/readyz',
      error: 'Workflow gateway readiness failed with HTTP 503.',
    }),
  ]);
  expect(readiness.body.degradedDependencyError).toContain('sibling-worker.neutral.svc.cluster.local:8002/readyz');

  // Unaffected route continues serving HTTP 200 cleanly while sibling workflow gateways are down!
  const unaffected = await health.request('GET', '/unaffected');
  expect(unaffected).toEqual({ status: 200, body: { ok: true, served: 'unaffected' } });

  // Once the sibling workflow gateways recover, the background check clears degraded state cleanly.
  siblingDown = false;
  recoveryTick?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(recoveryCleared).toBe(true);
  expect(await health.health('/readyz')).toMatchObject({
    status: 200,
    body: { live: true, ready: true, degraded: false, startupDependency: 'ready' },
  });
}), 60_000);

it('actual query readiness tracks overlapping dependency awaits and removes only the completed frontier', async () => generated('query', async source => {
  const health = healthHarness();
  const runtime = runInNewContext(selected(source, ['ready', 'stopping', 'lastDependencyError', 'degradedDependencyError', 'pendingReadinessDependencies', 'server', 'readinessCheck']) + '\n({ readinessCheck })', {
    createServer: health.createServer, AbortController, console, operationAuthority: { preparationPhase: 'authority-schema' },
  });
  const left = latch(), right = latch(), duplicate = latch();
  const calls = [runtime.readinessCheck('operation-authority', () => left.promise), runtime.readinessCheck('database:neutral', () => right.promise), runtime.readinessCheck('operation-authority', () => duplicate.promise)];
  expect(await health.health('/ready')).toMatchObject({ status: 503, body: { pendingDependencies: ['operation-authority', 'database:neutral'] } });
  left.release(); await calls[0];
  expect((await health.health('/ready')).body.pendingDependencies).toEqual(['operation-authority', 'database:neutral']);
  duplicate.release(); await calls[2];
  expect((await health.health('/ready')).body.pendingDependencies).toEqual(['database:neutral']);
  right.release(); await calls[1];
  expect((await health.health('/ready')).body.pendingDependencies).toEqual([]);
  const cause = new Error('neutral-readiness-failure');
  await expect(runtime.readinessCheck('identity', async () => { throw cause; })).rejects.toMatchObject({ cause });
  expect((await health.health('/ready')).body.pendingDependencies).toEqual([]);
  // A single transient database socket/pool recycle (e.g. PgBouncer 08P01) retries once immediately
  // on a fresh pooled connection so healthy readiness never flaps to 503; repeated failures still fail closed.
  let transientAttempts = 0;
  await expect(runtime.readinessCheck('database:neutral', async () => {
    transientAttempts += 1;
    if (transientAttempts === 1) throw Object.assign(new Error('server conn crashed?'), { code: '08P01' });
    return [{ archimancy_ready: 1 }];
  })).resolves.toEqual([{ archimancy_ready: 1 }]);
  expect(transientAttempts).toBe(2);

  let persistentAttempts = 0;
  await expect(runtime.readinessCheck('database:neutral', async () => {
    persistentAttempts += 1;
    throw Object.assign(new Error('server conn crashed?'), { code: '08P01' });
  })).rejects.toThrow(/Provider database:neutral not ready\./u);
  expect(persistentAttempts).toBe(2);
}), 60_000);

it('mixed reactive gateway stays ready (200 degraded) when EventLog transport is unavailable, recovers automatically, and still fails 503 on DB loss', async () => generated('mixed-query', async source => {
  const health = healthHarness();
  let eventLogDown = true;
  let dbDown = false;
  let sleepResolve: (() => void) | undefined;
  const readyCalls: Array<unknown> = [];
  const warns: string[] = [];
  const infos: string[] = [];
  const errors: string[] = [];

  const intakeSqlVar = `database_${createHash('sha256').update('intake').digest('hex').slice(0, 12)}Sql`;
  const runtime = runInNewContext(
    selected(source, [
      'ready',
      'stopping',
      'lastDependencyError',
      'degradedDependencyError',
      'pendingReadinessDependencies',
      'dependencyMonitor',
      'server',
      'monitorDependencies',
      'readinessCheck',
      'providerReadinessError',
      'recoverableCommandEventLogReadiness',
      'recoverableSearchReadiness',
      'recoverableProjectionReadiness',
      'isRecoverableProjectionReadinessError',
    ]) + '\n({ monitorDependencies, stop: () => { stopping = true; } })',
    {
      createServer: health.createServer,
      AbortController,
      Error,
      process: { env: {} },
      console: {
        warn: (message: string) => warns.push(String(message)),
        info: (message: string) => infos.push(String(message)),
        error: (message: string) => errors.push(String(message)),
      },
      operationAuthority: { preparationPhase: 'ready' },
      prepareOperationAuthority: async () => undefined,
      [intakeSqlVar]: { unsafe: async () => [{ archimancy_ready: 1 }] },
      commandGateway: {
        ready: async (options?: { readonly includeEventLog?: boolean }) => {
          readyCalls.push(options);
          if (dbDown) throw new Error('postgres connection refused');
        },
      },
      kubernetesGateway: undefined,
      verifyIdentityReadiness: async () => undefined,
      applicationEventLogPublisher: {
        verify: async () => {
          if (eventLogDown) throw new Error('connect ECONNREFUSED 127.0.0.1:6420');
        },
      },
      abortableSleep: () => new Promise<void>(resolve => { sleepResolve = resolve; }),
    },
  );

  const monitorPromise = runtime.monitorDependencies();
  await new Promise(resolve => setImmediate(resolve));

  // EventLog outage keeps /ready HTTP 200 (degraded) while verifying DB with includeEventLog: false.
  expect(readyCalls).toEqual([{ includeEventLog: false }]);
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: {
      ready: true,
      degraded: true,
      degradedDependencyError: expect.stringContaining('Provider command-gateway:event-log not ready.'),
    },
  });
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain('archimancy-gateway-dependency-degraded');

  // Repeated degraded monitor ticks do not spam duplicate warnings.
  sleepResolve?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(warns).toHaveLength(1);

  // EventLog recovery clears degraded state automatically and emits a single recovery log.
  eventLogDown = false;
  sleepResolve?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: { ready: true, degraded: false },
  });
  expect(infos).toHaveLength(1);
  expect(infos[0]).toContain('archimancy-gateway-dependency-recovered');

  // Core database loss still fails closed with HTTP 503.
  dbDown = true;
  sleepResolve?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(await health.health('/ready')).toMatchObject({
    status: 503,
    body: {
      ready: false,
      lastDependencyError: expect.stringContaining('Provider command-gateway not ready.'),
    },
  });
  expect(errors.some(message => message.includes('postgres connection refused'))).toBe(true);

  runtime.stop();
  sleepResolve?.();
  await monitorPromise;
}), 60_000);

it('actual agent initialization reports its sequential store and authority waits', async () => generated('agent', async source => {
  const health = healthHarness();
  const attempt = latch(), conversation = latch(), authority = latch();
  const runtime = runInNewContext(selected(source, ['ready', 'stopping', 'lastDependencyError', 'startupDependency', 'activeRequestControllers', 'initializeDependencies', 'server']) + '\n({ initializeDependencies })', {
    createServer: health.createServer, AbortController, URL, console, attemptStore: { prepare: () => attempt.promise }, conversationStore: { prepare: () => conversation.promise },
    operationAuthority: { preparationPhase: 'observation-write', prepare: () => authority.promise },
  });
  const initializing = runtime.initializeDependencies();
  expect(await health.health('/readyz')).toMatchObject({ status: 503, body: { startupDependency: 'attempt-store' } });
  attempt.release(); await Promise.resolve(); await Promise.resolve();
  expect(await health.health('/readyz')).toMatchObject({ status: 503, body: { startupDependency: 'conversation-store' } });
  conversation.release(); await Promise.resolve(); await Promise.resolve();
  expect(await health.health('/readyz')).toMatchObject({ status: 503, body: { startupDependency: 'operation-authority', operationAuthorityPhase: 'observation-write' } });
  authority.release(); await initializing;
  expect(await health.health('/readyz')).toMatchObject({ status: 200, body: { ready: true, startupDependency: 'ready' } });
}), 60_000);

it('search projection stays ready (200 degraded) during rebuild when an active generation is serving, retires all previous generations after rebuild, and returns 503 if DB is unreachable', async () => generated('search-projection', async source => {
  const health = healthHarness();
  const runtimeVarMatch = /const (search_runtime_[a-f0-9]+)\s*=/u.exec(source.getText(source));
  if (!runtimeVarMatch?.[1]) throw new Error('Missing search runtime variable in emitted projection');
  const runtimeVar = runtimeVarMatch[1];

  let syncCall = 0;
  let dbUnreachable = false;
  let rebuildFailOnce = true;
  let sleepResolve: (() => void) | undefined;
  const sleepDelays: number[] = [];
  let activeGeneration = 'gen-live-1';
  let previousGenerations = ['gen-old-0'];
  const retired: string[] = [];
  const rebuildLatch = latch();

  const searchRuntimeMock = {
    state: () => ({
      activeGeneration,
      checkpoint: 42,
      state: 'rebuildRequired',
      previousGenerations: [...previousGenerations],
    }),
    refresh: async () => {
      if (dbUnreachable) throw new Error('postgres connection refused');
      return {
        activeGeneration,
        checkpoint: 42,
        state: 'current',
        previousGenerations: [...previousGenerations],
      };
    },
    synchronize: async () => {
      syncCall += 1;
      if (syncCall <= 2) {
        throw new ApplicationSearchHistoryLossError('record-identities', 42, 100);
      }
      if (dbUnreachable) throw new Error('postgres connection refused');
      return { applied: 0, checkpoint: 100, exhausted: true };
    },
    rebuild: async ({ generation }: { readonly generation: string }) => {
      if (rebuildFailOnce) {
        rebuildFailOnce = false;
        throw new Error('transient snapshot barrier');
      }
      await rebuildLatch.promise;
      const previous = activeGeneration;
      activeGeneration = generation;
      previousGenerations = [...previousGenerations, previous];
      return {
        generation,
        previousGeneration: previous,
        publishedCheckpoint: 100,
      };
    },
    retire: async (gen: string) => {
      retired.push(gen);
      previousGenerations = previousGenerations.filter((candidate) => candidate !== gen);
    },
  };

  const runtime = runInNewContext(
    `${selected(source, [
      'initialSearchState',
      'generation',
      'checkpoint',
      'hasServingGeneration',
      'ready',
      'stopping',
      'phase',
      'lastError',
      'processed',
      'loopController',
      'server',
      'retirePreviousGenerations',
      'synchronize',
    ])}\n({ synchronize, stop: () => { stopping = true; } })`,
    {
      createServer: health.createServer,
      AbortController,
      Error,
      Date,
      Array,
      Boolean,
      ApplicationSearchHistoryLossError,
      console: { error() {}, warn() {}, info() {} },
      [runtimeVar]: searchRuntimeMock,
      searchPoller: {
        recordIdle: () => 1_000,
        recordActive() {},
        wait: () => new Promise<void>(resolve => { sleepResolve = resolve; }),
      },
      abortableSleep: (ms: number) => {
        sleepDelays.push(ms);
        return new Promise<void>(resolve => { sleepResolve = resolve; });
      },
    },
  );

  // Immediately on boot with an active serving generation, /ready is 200 (degraded/rebuilding).
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: { ready: true, degraded: true, phase: 'rebuilding', generation: 'gen-live-1' },
  });

  const loopPromise = runtime.synchronize();
  await new Promise(resolve => setImmediate(resolve));

  // Even after a transient rebuild failure while PG is reachable, active generation keeps /ready 200 (degraded)
  // and applies bounded rebuild-failure backoff (10s on first failure) instead of looping every 5s.
  expect(sleepDelays[0]).toBe(10_000);
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: { ready: true, degraded: true, phase: 'degraded', lastError: 'transient snapshot barrier' },
  });

  // Next retry enters rebuild: /ready stays 200 (rebuilding) while rebuild runs in background.
  sleepResolve?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: { ready: true, degraded: true, phase: 'rebuilding' },
  });

  // Once rebuild completes, it swaps generations AND retires BOTH the previous generation and older unretired ones.
  rebuildLatch.release();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  expect(retired).toEqual(expect.arrayContaining(['gen-old-0', 'gen-live-1']));
  expect(previousGenerations).toEqual([]);
  expect(await health.health('/ready')).toMatchObject({
    status: 200,
    body: { ready: true, degraded: false, phase: 'current' },
  });

  // If PostgreSQL becomes unreachable, /ready fails closed with HTTP 503.
  dbUnreachable = true;
  sleepResolve?.();
  await new Promise(resolve => setImmediate(resolve));
  expect(await health.health('/ready')).toMatchObject({
    status: 503,
    body: { ready: false, phase: 'failed' },
  });

  runtime.stop();
  sleepResolve?.();
  await loopPromise;
}), 60_000);

it('stream processor stays ready (200 degraded) during bounded Postgres 55P03 lock contention, recovers cleanly, and fails closed on ceiling or non-lock errors', async () => {
  const output = await mkdtemp(join(tmpdir(), 'archimancy-stream-lock-contention-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({
      graph: reactiveProcessorGraphFixture('event', 3, 37),
      outDir: output,
      entrypoint: import.meta.filename,
      executionTarget: 'local',
    });
    const artifact = artifacts.find(value => value.kind === 'streamProcessorWorker');
    if (!artifact) throw new Error('Missing real stream-processor artifact');
    const raw = await readFile(join(dirname(artifact.sourcePath), 'stream-processor.generated.ts'), 'utf8');
    const parsed = ts.createSourceFile('stream-processor.generated.ts', raw, ts.ScriptTarget.Latest, true);
    const snippet = selected(parsed, [
      'processorName', 'processorStreamName', 'processorLeaseTtlMs',
      'processorLockContentionReadyCeilingMs', 'processorRetryReadyCeilingMs', 'processorLeaseOwner',
      'ready', 'stopping', 'lastError', 'checkpoint', 'processed', 'deadLettered', 'lastSuccessfulCycleAt',
      'lastLockTimeoutAt', 'lockTimeoutSince', 'lastLockTimeoutLoggedAt',
      'retryingSince', 'lastRetryAt', 'leaseHealthy', 'lastLeaseHeartbeatAt',
      'role', 'phase', 'phaseSince', 'waitingOn', 'activeLease', 'observedHolder',
      'setPhase', 'isPostgresLockTimeoutError', 'classifyCycleErrorWaitingOn',
      'loopController', 'streamPoller', 'health', 'lastRetentionAt', 'loop',
    ]);

    let statusFn: (() => { readonly ready: boolean; readonly body: Record<string, unknown> }) | undefined;
    let sleepResolve: (() => void) | undefined;
    const sleepDelays: number[] = [];
    const warnings: string[] = [];
    const errors: unknown[] = [];
    let sourceCloseCount = 0;
    let sourceCreateCount = 0;
    let step = 0;
    let nowMs = 1_800_000_000_000;
    const FakeDate = Object.assign(function FakeDate(...args: unknown[]) {
      return args.length === 0 ? new Date(nowMs) : new Date(args[0] as number | string);
    }, { now: () => nowMs, parse: Date.parse });

    const vm = runInNewContext(
      `${snippet}\n({ loop, stop: () => { stopping = true; } })`,
      {
        Date: FakeDate,
        Math,
        Number,
        Reflect,
        JSON,
        Error,
        AbortController,
        process: { env: {}, pid: 1 },
        randomUUID: () => '12345678-1234-1234-1234-1234567890ab',
        console: {
          warn: (msg: string) => warnings.push(msg),
          error: (err: unknown) => errors.push(err),
        },
        createAdaptiveIdlePoller: () => ({
          recordIdle: () => 50,
          recordActive() {},
          wake() {},
          wait: () => new Promise<void>((resolve) => { sleepResolve = resolve; }),
        }),
        serveApplicationStreamProcessorHealth: (cfg: { status: () => { readonly ready: boolean; readonly body: Record<string, unknown> } }) => {
          statusFn = cfg.status;
          return { close: async () => {} };
        },
        shutdown: async () => {},
        source: { close: async () => { sourceCloseCount += 1; } },
        createSource: () => {
          sourceCreateCount += 1;
          return { close: async () => { sourceCloseCount += 1; } };
        },
        store: {},
        stream: {},
        processorAuthoritySql: {},
        processorConcurrency: 3,
        processorMaxAckPending: 37,
        invokeAdmittedHandler: async () => {},
        processorAdmission: async () => ({}),
        processorOperationAuthority: { observe: async () => {} },
        enforcePostgresApplicationStreamRetention: async () => ({ deleted: 0 }),
        abortableSleep: (ms: number) => {
          sleepDelays.push(ms);
          return new Promise<void>((resolve) => { sleepResolve = resolve; });
        },
        runApplicationStreamProcessor: async () => {
          step += 1;
          if (step <= 2) {
            throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
          }
          if (step === 3) {
            return {
              checkpoint: 42, processed: 1, deadLettered: 0, exhausted: true,
              leaseAcquired: true, leaseOwner: 'owner-1', leaseFence: 1,
              leaseExpiresAt: new Date(nowMs + 30_000).toISOString(),
            };
          }
          if (step === 4) {
            throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
          }
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        },
      },
    );

    const loopPromise = vm.loop();
    await new Promise((resolve) => setImmediate(resolve));

    // Attempt 1: 55P03 lock timeout keeps /ready 200 (degraded) without tearing down source, with 1000ms retry.
    expect(statusFn?.()).toMatchObject({
      ready: true,
      body: { ready: true, degraded: true, phase: 'backoff', waitingOn: { reason: 'postgres-lock-timeout' } },
    });
    expect(sourceCloseCount).toBe(0);
    expect(sourceCreateCount).toBe(0);
    expect(sleepDelays).toEqual([1000]);
    expect(warnings).toHaveLength(1);
    expect(errors).toHaveLength(0);

    // Attempt 2 (within 30s): stays ready degraded and rate-limits warning log.
    nowMs += 5_000;
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusFn?.()).toMatchObject({ ready: true, body: { ready: true, degraded: true } });
    expect(warnings).toHaveLength(1);

    // Attempt 3: lock releases and cycle succeeds -> clears degraded & waitingOn.
    nowMs += 5_000;
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    const healthy = statusFn?.();
    expect(healthy?.ready).toBe(true);
    expect(healthy?.body.degraded).toBeUndefined();
    expect(healthy?.body.waitingOn).toBeUndefined();
    expect(healthy?.body.phase).toBe('idle');

    // Attempt 4: 55P03 lock contention exceeding the 5m ceiling fails closed (503).
    nowMs += 5_000;
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusFn?.()).toMatchObject({ ready: true, body: { ready: true, degraded: true } });
    nowMs += 301_000;
    expect(statusFn?.()).toMatchObject({ ready: false, body: { ready: false } });

    // Attempt 5: non-lock-timeout failure (ECONNREFUSED) fails closed immediately with 503 and recreates source.
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusFn?.()).toMatchObject({ ready: false, body: { ready: false, phase: 'backoff' } });
    expect(sourceCloseCount).toBe(1);
    expect(sourceCreateCount).toBe(1);
    expect(sleepDelays.at(-1)).toBe(5000);
    expect(errors).toHaveLength(1);

    vm.stop();
    sleepResolve?.();
    await loopPromise;
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 60_000);

it('stream processor stays ready (200 degraded) during single-event handler retries, fails closed on pause, DB/lease loss, or ceiling', async () => {
  const output = await mkdtemp(join(tmpdir(), 'archimancy-stream-handler-retry-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({
      graph: reactiveProcessorGraphFixture('event', 3, 37),
      outDir: output,
      entrypoint: import.meta.filename,
      executionTarget: 'local',
    });
    const artifact = artifacts.find(value => value.kind === 'streamProcessorWorker');
    if (!artifact) throw new Error('Missing real stream-processor artifact');
    const raw = await readFile(join(dirname(artifact.sourcePath), 'stream-processor.generated.ts'), 'utf8');
    const parsed = ts.createSourceFile('stream-processor.generated.ts', raw, ts.ScriptTarget.Latest, true);
    const snippet = selected(parsed, [
      'processorName', 'processorStreamName', 'processorLeaseTtlMs',
      'processorLockContentionReadyCeilingMs', 'processorRetryReadyCeilingMs', 'processorLeaseOwner',
      'ready', 'stopping', 'lastError', 'checkpoint', 'processed', 'deadLettered', 'lastSuccessfulCycleAt',
      'lastLockTimeoutAt', 'lockTimeoutSince', 'lastLockTimeoutLoggedAt',
      'retryingSince', 'lastRetryAt', 'leaseHealthy', 'lastLeaseHeartbeatAt',
      'role', 'phase', 'phaseSince', 'waitingOn', 'activeLease', 'observedHolder',
      'setPhase', 'isPostgresLockTimeoutError', 'classifyCycleErrorWaitingOn',
      'loopController', 'streamPoller', 'health', 'lastRetentionAt', 'loop',
    ]);

    let statusFn: (() => { readonly ready: boolean; readonly body: Record<string, unknown> }) | undefined;
    let sleepResolve: (() => void) | undefined;
    let runResolve: (() => void) | undefined;
    let runReject: ((error: unknown) => void) | undefined;
    let observedOnPhase: ((update: { readonly phase: string; readonly waitingOn?: Record<string, unknown> }) => void) | undefined;
    let observedOnHeartbeat: ((heartbeat: { readonly owner: string; readonly fence: number; readonly expiresAt: string; readonly ok: boolean }) => void) | undefined;
    let callCount = 0;
    let nowMs = 1_800_000_000_000;
    const FakeDate = Object.assign(function FakeDate(...args: unknown[]) {
      return args.length === 0 ? new Date(nowMs) : new Date(args[0] as number | string);
    }, { now: () => nowMs, parse: Date.parse });

    const vm = runInNewContext(
      `${snippet}\n({ loop, stop: () => { stopping = true; } })`,
      {
        Date: FakeDate,
        Math,
        Number,
        Reflect,
        JSON,
        Error,
        AbortController,
        process: { env: {}, pid: 1 },
        randomUUID: () => '12345678-1234-1234-1234-1234567890ab',
        console: { warn() {}, error() {} },
        createAdaptiveIdlePoller: () => ({
          recordIdle: () => 50,
          recordActive() {},
          wake() {},
          wait: () => new Promise<void>((resolve) => { sleepResolve = resolve; }),
        }),
        serveApplicationStreamProcessorHealth: (cfg: { status: () => { readonly ready: boolean; readonly body: Record<string, unknown> } }) => {
          statusFn = cfg.status;
          return { close: async () => {} };
        },
        shutdown: async () => {},
        source: { close: async () => {} },
        createSource: () => ({ close: async () => {} }),
        store: {},
        stream: {},
        processorAuthoritySql: {},
        processorConcurrency: 3,
        processorMaxAckPending: 37,
        invokeAdmittedHandler: async () => {},
        processorAdmission: async () => ({}),
        processorOperationAuthority: { observe: async () => {} },
        enforcePostgresApplicationStreamRetention: async () => ({ deleted: 0 }),
        abortableSleep: () => new Promise<void>((resolve) => { sleepResolve = resolve; }),
        runApplicationStreamProcessor: async (opts: {
          readonly onPhase?: (update: { readonly phase: string; readonly waitingOn?: Record<string, unknown> }) => void;
          readonly onLeaseHeartbeat?: (heartbeat: { readonly owner: string; readonly fence: number; readonly expiresAt: string; readonly ok: boolean }) => void;
        }) => {
          callCount += 1;
          observedOnPhase = opts.onPhase;
          observedOnHeartbeat = opts.onLeaseHeartbeat;
          if (callCount === 1) {
            return {
              checkpoint: 10, processed: 1, deadLettered: 0, exhausted: true,
              leaseAcquired: true, leaseOwner: 'owner-1', leaseFence: 1,
              leaseExpiresAt: new Date(nowMs + 30_000).toISOString(),
            };
          }
          return await new Promise((resolve, reject) => {
            runResolve = () => resolve({
              checkpoint: 11, processed: 1, deadLettered: 0, exhausted: true,
              leaseAcquired: true, leaseOwner: 'owner-1', leaseFence: 1,
              leaseExpiresAt: new Date(nowMs + 30_000).toISOString(),
            });
            runReject = reject;
          });
        },
      },
    );

    const loopPromise = vm.loop();
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusFn?.()).toMatchObject({ ready: true, body: { ready: true, phase: 'idle' } });

    // Cycle 2 enters a slow event retry lasting well beyond the 60s idle freshness window while lease heartbeats stay healthy.
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    observedOnHeartbeat?.({ owner: 'owner-1', fence: 1, expiresAt: new Date(nowMs + 30_000).toISOString(), ok: true });
    observedOnPhase?.({
      phase: 'retrying',
      waitingOn: {
        reason: 'handler-retry',
        processor: 'audit-consumer',
        stream: 'records.updated.v1',
        eventId: 'evt-slow-1',
        attempt: 8,
        maxAttempts: 12,
        detail: 'Step "execute" timed out after 30000ms',
      },
    });
    // Advance 120s (past 60s cycle freshness) with healthy lease heartbeats -> stays ready (200 degraded)!
    nowMs += 120_000;
    observedOnHeartbeat?.({ owner: 'owner-1', fence: 1, expiresAt: new Date(nowMs + 30_000).toISOString(), ok: true });
    expect(statusFn?.()).toMatchObject({
      ready: true,
      body: {
        ready: true,
        degraded: true,
        phase: 'retrying',
        waitingOn: {
          reason: 'handler-retry',
          eventId: 'evt-slow-1',
          attempt: 8,
          maxAttempts: 12,
        },
      },
    });

    // If DB/lease heartbeat fails while retrying -> fails closed (503) immediately!
    observedOnHeartbeat?.({ owner: 'owner-1', fence: 1, expiresAt: new Date(nowMs + 30_000).toISOString(), ok: false });
    expect(statusFn?.()).toMatchObject({ ready: false, body: { ready: false } });

    // Lease heartbeat recovers -> returns to 200 degraded while still within retry budget.
    observedOnHeartbeat?.({ owner: 'owner-1', fence: 1, expiresAt: new Date(nowMs + 30_000).toISOString(), ok: true });
    expect(statusFn?.()).toMatchObject({ ready: true, body: { ready: true, degraded: true } });

    // Exceeding the bounded retry safety ceiling fails closed (503).
    nowMs += 3_700_000;
    observedOnHeartbeat?.({ owner: 'owner-1', fence: 1, expiresAt: new Date(nowMs + 30_000).toISOString(), ok: true });
    expect(statusFn?.()).toMatchObject({ ready: false, body: { ready: false } });

    // Event recovers -> clears degraded state and returns to healthy idle.
    runResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    const recovered = statusFn?.();
    expect(recovered?.ready).toBe(true);
    expect(recovered?.body.degraded).toBeUndefined();
    expect(recovered?.body.phase).toBe('idle');

    // Cycle 3 exhausts retries and pauses (ApplicationStreamProcessorPausedError) -> fails closed (503) with processor-paused!
    sleepResolve?.();
    await new Promise((resolve) => setImmediate(resolve));
    runReject?.(Object.assign(new Error('Stream processor audit-consumer paused at event evt-poison: Timed out'), {
      code: 'ARCHIMANCY_STREAM_PROCESSOR_PAUSED',
    }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(statusFn?.()).toMatchObject({
      ready: false,
      body: {
        ready: false,
        phase: 'backoff',
        waitingOn: { reason: 'processor-paused' },
      },
    });

    vm.stop();
    sleepResolve?.();
    await loopPromise;
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 60_000);
