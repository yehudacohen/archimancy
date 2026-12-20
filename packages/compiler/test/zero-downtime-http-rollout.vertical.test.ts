// typecast-file-boundary: Neutral zero-downtime HTTP rollout regression tests inspecting compiled K8s manifests and exercising real HTTP readiness + SIGTERM drain behavior.
import { createServer, request as httpRequest, Agent as HttpAgent } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import {
  generatedCloseServerSource,
  generatedHealthProbeBranchSource,
  generatedHttpPreStopDrainSeconds,
  generatedHttpPreStopLifecycle,
  generatedHttpTerminationGracePeriodSeconds,
  generatedShutdownSource,
} from '../src/generated-worker-prelude.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

describe('zero-downtime HTTP rollout (preStop drain, readiness gating, and graceful SIGTERM)', () => {
  it('emits lifecycle.preStop and 35s terminationGracePeriodSeconds on compiled query-gateway and typed HTTP Deployments while preserving maxUnavailable: 0', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-zero-downtime-manifests-'));
    cleanups.push(() => rm(outDir, { recursive: true, force: true }));

    // 1. Query gateway Deployment via application-reactive emitter.
    const application = app('neutral-zero-downtime', { namespace: 'neutral-zero-downtime' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'neutral-zero-downtime',
      subject: 'reader',
      audience: ['neutral-zero-downtime'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const itemsTable = pgTable('neutral_rollout_items', {
      id: text('id').primaryKey(),
      label: text('label').notNull(),
    });
    const database = application.database.postgres('main', { schema: { items: itemsTable } });
    const Item = application.model(itemsTable, { name: 'RolloutItem', database });
    const listQuery = application.query('rollout-items.list.v1', {
      input: type({}),
      output: type({ items: 'string[]' }),
      database,
      reads: [Item],
      budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
      authorize: () => true,
      run: async () => ({ items: ['ok'] }),
    });
    application.gateway('public-reads', {
      queries: [listQuery],
      deployment: {
        namespace: 'neutral-zero-downtime',
        cursorSecret: { name: 'rollout-cursor', key: 'secret' },
      },
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected compiled application graph.');
    const reactiveOutDir = join(outDir, 'reactive');
    const reactiveArtifacts = await emitGeneratedApplicationReactive({
      graph,
      entrypoint: import.meta.filename,
      outDir: reactiveOutDir,
      executionTarget: 'kubernetes',
    });
    const gatewayArtifact = reactiveArtifacts.find((artifact) => artifact.kind === 'queryGateway');
    expect(gatewayArtifact).toBeDefined();
    const gatewayDeployment = gatewayArtifact?.resources.find((resource) => resource.kind === 'Deployment');
    expect(gatewayDeployment).toBeDefined();
    expect(gatewayDeployment).toMatchObject({
      spec: {
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
        },
        template: {
          spec: {
            terminationGracePeriodSeconds: generatedHttpTerminationGracePeriodSeconds,
            containers: [
              expect.objectContaining({
                lifecycle: generatedHttpPreStopLifecycle,
                readinessProbe: expect.objectContaining({
                  httpGet: expect.objectContaining({ path: '/ready', port: 'http' }),
                }),
              }),
            ],
          },
        },
      },
    });
    expect(generatedHttpPreStopDrainSeconds).toBeGreaterThanOrEqual(5);
    expect(generatedHttpTerminationGracePeriodSeconds).toBeGreaterThanOrEqual(35);

    // Verify generated query gateway runtime source includes startup gate, Connection: close during drain, and closeIdleConnections.
    const gatewayRuntimeSource = await readFile(join(dirname(gatewayArtifact!.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(gatewayRuntimeSource).toContain('let ready = false; let initialized = false; let stopping = false;');
    expect(gatewayRuntimeSource).toContain("if (!initialized) { outgoing.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' });");
    expect(gatewayRuntimeSource).toContain("if (stopping) outgoing.setHeader('connection', 'close');");
    expect(gatewayRuntimeSource).toContain('server.closeIdleConnections?.();');
    expect(gatewayRuntimeSource).toContain('20000');

    // 2. Typed HTTP Deployment via application-http emitter (kubernetes target).
    const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const httpOutDir = join(outDir, 'http');
    const httpArtifacts = await emitGeneratedApplicationHttpServers({
      graph: discovered.value.graph,
      entrypoint,
      outDir: httpOutDir,
      executionTarget: 'kubernetes',
    });
    expect(httpArtifacts).toHaveLength(1);
    const httpDeployment = httpArtifacts[0]?.resources.find((resource) => resource.kind === 'Deployment');
    expect(httpDeployment).toMatchObject({
      spec: {
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
        },
        template: {
          spec: {
            terminationGracePeriodSeconds: generatedHttpTerminationGracePeriodSeconds,
            containers: [
              expect.objectContaining({
                lifecycle: generatedHttpPreStopLifecycle,
                readinessProbe: expect.objectContaining({
                  httpGet: expect.objectContaining({ path: '/readyz', port: 'http' }),
                }),
              }),
            ],
          },
        },
      },
    });
    const httpRuntimeSource = await readFile(join(httpOutDir, httpArtifacts[0]!.name, 'http.generated.ts'), 'utf8');
    expect(httpRuntimeSource).toContain('let initialized = false;');
    expect(httpRuntimeSource).toContain('if (!initialized) {');
    expect(httpRuntimeSource).toContain("if (stopping) {\n    nodeResponse.setHeader('connection', 'close');\n  }");
    expect(httpRuntimeSource).toContain('15_000');
    expect(httpRuntimeSource).toContain('22_000');
  }, 60_000);

  it('keeps /ready and traffic at 503 until initialized, then completes in-flight requests with 200 and Connection: close on SIGTERM drain', async () => {
    // Build a real HTTP server using the exact emitted health-probe, drain, and close-server snippets.
    let releaseInFlight!: () => void;
    const inFlightStarted = new Promise<void>((resolve) => {
      releaseInFlight = resolve;
    });
    let resolveInFlightWork!: () => void;
    const inFlightWork = new Promise<void>((resolve) => {
      resolveInFlightWork = resolve;
    });

    const healthBranch = generatedHealthProbeBranchSource({
      livePath: '/live',
      readyPath: '/ready',
      readyExpression: 'ready && !stopping',
      bodyExpression: '{ ready, stopping }',
    });
    const shutdownCode = generatedShutdownSource(
      generatedCloseServerSource('server', { closeIdleConnections: true, forceTimeoutMs: 5_000 }),
      { registerSignals: false },
    );

    const buildHarness = new Function(
      'createServer',
      'onSlowStart',
      'slowWork',
      `
      let ready = false;
      let initialized = false;
      let stopping = false;
      const server = createServer(async (incoming, outgoing) => {
        ${healthBranch}
        if (!initialized) {
          outgoing.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' });
          outgoing.end(JSON.stringify({ error: 'not_ready' }));
          return;
        }
        if (stopping) outgoing.setHeader('connection', 'close');
        if (incoming.url === '/slow') {
          onSlowStart();
          await slowWork;
          if (stopping) outgoing.setHeader('connection', 'close');
        }
        outgoing.writeHead(200, { 'content-type': 'application/json' });
        outgoing.end(JSON.stringify({ ok: true, path: incoming.url }));
      });
      ${shutdownCode}
      return {
        server,
        markReady: () => { initialized = true; ready = true; },
        shutdown,
        state: () => ({ ready, initialized, stopping }),
      };
      `,
    );

    // typecast: dynamically constructed neutral test harness exposing server and lifecycle controls.
    const harness = buildHarness(createServer, releaseInFlight, inFlightWork) as {
      server: ReturnType<typeof createServer>;
      markReady: () => void;
      shutdown: () => Promise<void>;
      state: () => { ready: boolean; initialized: boolean; stopping: boolean };
    };

    await new Promise<void>((resolve) => harness.server.listen(0, '127.0.0.1', resolve));
    const address = harness.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port.');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    cleanups.push(async () => {
      if (harness.server.listening) {
        harness.server.closeAllConnections?.();
        await new Promise<void>((resolve) => harness.server.close(() => resolve()));
      }
    });

    // 1. Before initialization: /live is 200, /ready is 503, data route is 503 (never serves uninitialized handlers).
    const preLive = await fetch(`${baseUrl}/live`);
    expect(preLive.status).toBe(200);
    const preReady = await fetch(`${baseUrl}/ready`);
    expect(preReady.status).toBe(503);
    const preData = await fetch(`${baseUrl}/data`);
    expect(preData.status).toBe(503);

    // 2. Once initialized: /ready and /data both return 200; establish an idle keep-alive socket too.
    harness.markReady();
    const keepAliveAgent = new HttpAgent({ keepAlive: true, maxSockets: 2 });
    cleanups.push(async () => { keepAliveAgent.destroy(); });
    const getWithAgent = (path: string) => new Promise<{ status: number; connection: string | undefined; body: string }>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, agent: keepAliveAgent }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          connection: res.headers.connection,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      req.on('error', reject);
      req.end();
    });
    const readyRes = await getWithAgent('/ready');
    expect(readyRes.status).toBe(200);
    const dataRes = await getWithAgent('/data');
    expect(dataRes.status).toBe(200);
    expect(JSON.parse(dataRes.body)).toEqual({ ok: true, path: '/data' });

    // 3. Start an in-flight request while an idle keep-alive socket is open, trigger SIGTERM shutdown,
    // confirm /ready flips immediately while in-flight completes 200 with Connection: close and shutdown exits promptly (not blocked on idle socket).
    const slowPromise = fetch(`${baseUrl}/slow`);
    await inFlightStarted;
    const shutdownStartedAt = Date.now();
    const shutdownPromise = harness.shutdown();
    expect(harness.state()).toEqual({ ready: false, initialized: true, stopping: true });

    // Finish the in-flight work; request must succeed with 200 (not fast 503) and shutdown must complete cleanly without waiting for the 5s force timer.
    resolveInFlightWork();
    const slowRes = await slowPromise;
    expect(slowRes.status).toBe(200);
    expect(slowRes.headers.get('connection')?.toLowerCase()).toBe('close');
    expect(await slowRes.json()).toEqual({ ok: true, path: '/slow' });
    await shutdownPromise;
    expect(Date.now() - shutdownStartedAt).toBeLessThan(3_000);
  });
});
