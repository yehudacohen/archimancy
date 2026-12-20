import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import type { ApplicationGraph, ApplicationGatewayNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { emitGeneratedLocalApplicationHost } from '../src/application-host/local.js';
import { applicationProcessReadiness } from '../../deployment-alchemy/src/application-process-resource.js';

const graph: ApplicationGraph = {
  apiVersion: 'archimancy.appGraph/v1alpha1',
  kind: 'ApplicationGraph',
  metadata: { name: 'local-host', namespace: 'local-host' },
  nodes: [{
    id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost',
    stability: 'experimental', interface: 'ApplicationHost', implementation: 'managed-application-host',
    config: { host: { kind: 'managed-application-host' } },
  }, {
    id: 'provider.IdentityProvider', kind: 'provider', name: 'IdentityProvider',
    stability: 'experimental', interface: 'IdentityProvider', implementation: 'identity-provider',
    config: { identity: {
      authenticationSource: 'async () => undefined',
      // Controlled provider transport test, not real session qualification.
      identityHttpSource: `async (request) => {
        // Model a provider-owned background handle after the request finishes.
        // The standalone executable must still exit after draining and disposal.
        setInterval(() => {}, 60_000);
        const body = await request.text();
        const headers = new Headers({ 'content-type': 'text/plain' });
        headers.append('set-cookie', 'first=one; HttpOnly; Path=/');
        headers.append('set-cookie', 'second=two; HttpOnly; Path=/');
        return new Response(new ReadableStream({ start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode(request.headers.get('cookie') + ':'));
          controller.enqueue(encoder.encode(body));
          controller.close();
        } }), { status: 202, headers });
      }`,
    } },
  }],
  edges: [],
  providerRequirements: [],
  providerBindings: [],
  compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
};

it('bundles an API host that runs under Node, serves gateway health and terminates cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-host-'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const entrypoint = join(root, 'application.ts');
    await writeFile(entrypoint, 'export {};');
    const artifact = await emitGeneratedLocalApplicationHost({ graph, entrypoint, outDir: join(root, 'host') });
    if (!artifact) throw new Error('Expected standalone host');
    expect(artifact.readiness).toEqual({ path: '/__archimancy/v1/readyz', port: 3000 });
    expect(artifact.listenerHandoff).toBe('loopback-http');
    expect(artifact.digest).toBe(`sha256:${createHash('sha256').update(await readFile(artifact.source)).digest('hex')}`);
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
    child = spawn(process.execPath, [artifact.source], {
      cwd: root,
      env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(address.port),
        ARCHIMANCY_LOCAL_LISTENER_CHECK: 'neutral-owned-listener' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let diagnostics = '';
    child.stderr?.on('data', (bytes) => { diagnostics += String(bytes); });
    const exited = once(child, 'exit');
    const origin = `http://127.0.0.1:${address.port}`;
    let ready = false;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        ready = (await fetch(`${origin}/-/healthz`, { signal: AbortSignal.timeout(500) })).ok;
      } catch { /* Startup is asynchronous; bound the probe below. */ }
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(ready, diagnostics).toBe(true);
    expect(await (await fetch(`${origin}/__archimancy/v1/healthz`)).json()).toEqual({ live: true });
    const readiness = await fetch(`${origin}${artifact.readiness.path}`);
    expect(readiness.ok).toBe(true);
    expect(readiness.headers.has('x-archimancy-local-listener-check')).toBe(false);
    expect(await readiness.json()).toMatchObject({ ready: true, localReady: true, objectStorageReady: true,
      remoteDependencyCount: 0, pendingRemoteDependencyCount: 0, firstPendingDependencyIndex: -1 });
    const challenge = await fetch(origin + artifact.readiness.path, {
      headers: { 'x-archimancy-local-listener-check': 'neutral-owned-listener' },
    });
    expect(challenge.ok).toBe(true);
    expect(challenge.headers.get('x-archimancy-local-listener-check')).toBe('neutral-owned-listener');
    await challenge.body?.cancel();
    expect((await fetch(`${origin}/unmatched`)).status).toBe(404);
    const transport = await fetch(`${origin}/__archimancy/v1/identity/transport`, {
      method: 'POST', headers: { cookie: 'incoming=session' }, body: 'streamed payload',
    });
    expect(transport.status).toBe(202);
    expect(transport.headers.getSetCookie()).toEqual(['first=one; HttpOnly; Path=/', 'second=two; HttpOnly; Path=/']);
    expect(await transport.text()).toBe('incoming=session:streamed payload');
    child.kill('SIGTERM');
    expect(await exited).toEqual([0, null]);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('emits no host without one and refuses an invalid web artifact instead of omitting or substituting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-web-host-'));
  try {
    const options = { graph, entrypoint: join(root, 'application.ts'), outDir: join(root, 'host') };
    expect(await emitGeneratedLocalApplicationHost({ ...options, graph: { ...graph, nodes: [] } })).toBeUndefined();
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), '{}');
    // The built-web contract captures the actual artifact; a malformed manifest
    // fails closed rather than silently dropping the selected host.
    await expect(emitGeneratedLocalApplicationHost(options)).rejects.toThrow('valid server build manifest');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


it('emits no host process for an application that serves no HTTP surface', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-no-surface-'));
  try {
    // The Local runtime binds a managed host for every application; one that only runs background work
    // (workflows, jobs, processors) has nothing for it to serve, so Local starts no host rather than failing.
    const hostOnly = { ...graph, nodes: graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost') };
    expect(await emitGeneratedLocalApplicationHost({ graph: hostOnly, entrypoint: join(root, 'application.ts'), outDir: join(root, 'host') }))
      .toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('names the slow remote readiness receiver with exact workload identity and status without URLs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-host-dependencies-'));
  let child: ReturnType<typeof spawn> | undefined;
  let slowReady = false; let slowDelay = 0; let slowStatus = 503;
  const requestedPaths: string[] = [];
  const remotes = [createHttpServer((_request, response) => { response.writeHead(200); response.end('ready'); }),
    createHttpServer((request, response) => { requestedPaths.push(request.url ?? '');
      setTimeout(() => { response.writeHead(slowReady ? 200 : slowStatus); response.end('pending'); }, slowDelay); })];
  const ports: number[] = [];
  try {
    for (const remote of remotes) {
      remote.listen(0, '127.0.0.1'); await once(remote, 'listening');
      const address = remote.address(); if (!address || typeof address === 'string') throw new Error('Missing neutral listener'); ports.push(address.port);
    }
    const gateways: ApplicationGatewayNode[] = ['fast', 'researcher-tool-receiver'].map(name => ({ id: 'gateway.' + name, name,
      kind: 'gateway', stability: 'experimental', queries: [], commands: [], subscriptions: [], visibility: 'public',
      transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden',
      subscriptionLimits: { perPrincipal: 2, total: 4 }, routes: { snapshots: '/snapshot', subscriptions: '/subscribe',
        streamReplay: '/replay', streamSubscriptions: '/stream', commandSubmission: '/submit', commandProgress: '/progress' },
      resume: 'resumableInvalidation', materialization: 'generatedDeployment',
      deployment: { namespace: 'neutral', image: 'neutral.invalid/gateway:test', replicas: 1, port: 8080 } }));
    const entrypoint = join(root, 'application.ts'); await writeFile(entrypoint, 'export {};');
    const artifact = await emitGeneratedLocalApplicationHost({ graph: { ...graph, nodes: [...graph.nodes, ...gateways] }, entrypoint, outDir: join(root, 'host') });
    if (!artifact) throw new Error('Missing real emitted host');
    for (const gateway of gateways) expect(artifact.runtimeEndpoints).toContainEqual({ nodeId: gateway.id,
      environmentName: applicationRuntimeEndpointEnvironmentName(gateway.id) });
    const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
    const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing host port');
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    const endpoints = Object.fromEntries(gateways.map((gateway, index) => [applicationRuntimeEndpointEnvironmentName(gateway.id), 'http://127.0.0.1:' + ports[index]]));
    const control = join(root, 'neutral-probe-control.json'), preload = join(root, 'neutral-probe-control.mjs');
    await writeFile(control, '{}');
    await writeFile(preload, `import { readFileSync } from 'node:fs';
      const realFetch = globalThis.fetch; globalThis.fetch = async (...args) => {
        const value = JSON.parse(readFileSync(${JSON.stringify(control)}, 'utf8'));
        if (new URL(args[0]).port === '${ports[1]}' && value.code) {
          const leaf = Object.assign(new Error('private-message-must-never-escape'), { code: value.code });
          throw new TypeError('private-outer-message', { cause: leaf });
        }
        return realFetch(...args);
      };`);
    child = spawn(process.execPath, ['--import', preload, artifact.source], { cwd: root, env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(address.port), ...endpoints }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; child.stderr?.on('data', data => { stderr += String(data); });
    const exited = once(child, 'exit'), origin = 'http://127.0.0.1:' + address.port;
    const deadline = Date.now() + 15000; let response: Response | undefined;
    while (Date.now() < deadline && child.exitCode === null) {
      try { response = await fetch(origin + artifact.readiness.path, { signal: AbortSignal.timeout(2000) }); } catch {}
      if (response) break; await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(response, stderr).toBeDefined(); expect(response?.status).toBe(503);
    const body = await response?.json();
    expect(body).toMatchObject({ ready: false, pendingRemoteDependencyCount: 1, dependencies: [
      { name: 'fast', targetNodeId: 'gateway.fast', targetWorkloadId: 'runtime:reactive:gateway.fast', ready: true, lastHttpStatus: 200 },
      { name: 'researcher-tool-receiver', targetNodeId: 'gateway.researcher-tool-receiver', targetWorkloadId: 'runtime:reactive:gateway.researcher-tool-receiver', ready: false, lastHttpStatus: 503 },
    ] });
    for (const dependency of body.dependencies) { expect(dependency.observationAgeMs).toBeGreaterThanOrEqual(0); expect(dependency.observedAtUnixMs).toBeGreaterThan(0); }
    expect(JSON.stringify(body)).not.toContain('http://'); expect(JSON.stringify(body)).not.toContain('baseUrl');
    expect((await fetch(origin + '/__archimancy/v1/healthz')).status).toBe(200);
    expect((await fetch(origin + '/ready')).status).toBe(404);
    expect(requestedPaths.every(path => path === '/ready')).toBe(true);
    expect(body.dependencies[1]).toMatchObject({ probeFailureClass: 'status', probePath: '/ready', probePort: ports[1], probeHostClass: 'loopback', endpointSource: 'issued-environment' });
    slowStatus = 401;
    expect((await (await fetch(origin + artifact.readiness.path)).json()).dependencies[1]).toMatchObject({ lastHttpStatus: 401, probeFailureClass: 'status' });
    slowDelay = 1200;
    expect((await (await fetch(origin + artifact.readiness.path)).json()).dependencies[1]).toMatchObject({ lastHttpStatus: null, outcome: 'unavailable', probeFailureClass: 'timeout' });
    slowDelay = 0;
    remotes[1]?.closeAllConnections(); await new Promise<void>(resolve => remotes[1]?.close(() => resolve()));
    expect((await (await fetch(origin + artifact.readiness.path)).json()).dependencies[1]).toMatchObject({ probeFailureClass: 'refused', probePort: ports[1], probePath: '/ready' });
    for (const [code, classification] of [['ENOTFOUND', 'dns'], ['EAI_AGAIN', 'dns'], ['CERT_HAS_EXPIRED', 'tls'], ['ECONNRESET', 'reset'], ['EHOSTUNREACH', 'unreachable'], ['ERR_INVALID_URL', 'invalid-target'], ['PRIVATE_TOKEN_VALUE', 'unknown']]) {
      await writeFile(control, JSON.stringify({ code }));
      const classified = await (await fetch(origin + artifact.readiness.path)).json();
      expect(classified.dependencies[1]).toMatchObject({ probeFailureClass: classification });
      expect(JSON.stringify(classified)).not.toContain('private-'); expect(JSON.stringify(classified)).not.toContain(code);
    }
    await writeFile(control, '{}');
    remotes[1]?.listen(ports[1], '127.0.0.1'); if (remotes[1]) await once(remotes[1], 'listening');
    slowReady = true; slowDelay = 650;
    // A healthy slow receiver must remain observable within the owning probe.
    const props = { executable: process.execPath, args: [], cwd: root, configurationDigest: 'sha256:' + 'a'.repeat(64), environmentNames: [], sensitiveEnvironmentNames: [], healthUrl: origin + artifact.readiness.path, startupTimeoutMs: 5000 };
    expect(await applicationProcessReadiness(props, {}, Date.now() + 5000, async () => {})).toBe(true);
    expect(await applicationProcessReadiness(props, {}, Date.now() + 80, async () => {})).toBe(false);
    slowDelay = 0; expect((await fetch(origin + artifact.readiness.path)).status).toBe(200);
    child.kill('SIGTERM'); expect(await exited).toEqual([0, null]);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    for (const remote of remotes) { remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve())); }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('refuses a missing Local remote endpoint before the real generated host listens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-missing-local-endpoint-'));
  let child: ReturnType<typeof spawn> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const gateway: ApplicationGatewayNode = { id: 'gateway.receiver', name: 'receiver',
      kind: 'gateway', stability: 'experimental', queries: [], commands: [], subscriptions: [], visibility: 'public',
      transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden',
      subscriptionLimits: { perPrincipal: 2, total: 4 }, routes: { snapshots: '/snapshot', subscriptions: '/subscribe',
        streamReplay: '/replay', streamSubscriptions: '/stream', commandSubmission: '/submit', commandProgress: '/progress' },
      resume: 'resumableInvalidation', materialization: 'generatedDeployment',
      deployment: { namespace: 'neutral', image: 'neutral.invalid/gateway:test', replicas: 1, port: 8080 } };
    const entrypoint = join(root, 'application.ts'); await writeFile(entrypoint, 'export {};');
    const artifact = await emitGeneratedLocalApplicationHost({ graph: { ...graph, nodes: [...graph.nodes, gateway] }, entrypoint, outDir: join(root, 'host') });
    if (!artifact) throw new Error('Missing emitted host');
    const key = applicationRuntimeEndpointEnvironmentName(gateway.id);
    expect(artifact.runtimeEndpoints).toContainEqual({ nodeId: gateway.id, environmentName: key });
    const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
    const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing host port');
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    child = spawn(process.execPath, [artifact.source], { cwd: root, env: { PATH: process.env.PATH,
      HOST: '127.0.0.1', PORT: String(address.port), ARCHIMANCY_DEPLOYMENT_TARGET: 'local' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; child.stderr?.on('data', bytes => { stderr += String(bytes); });
    const exited = once(child, 'exit');
    const result = await Promise.race([exited, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('NEUTRAL_HOST_DID_NOT_REFUSE_MISSING_ENDPOINT')), 3000);
    })]);
    expect(result).toEqual([1, null]);
    expect(stderr).toContain('LOCAL_RUNTIME_ENDPOINT_PROJECTION_MISSING: ' + key);
    expect(stderr).toContain('receiver=gateway.receiver');
    expect(stderr).not.toContain('getaddrinfo');
    await expect(fetch('http://127.0.0.1:' + address.port + '/__archimancy/v1/healthz', { signal: AbortSignal.timeout(250) })).rejects.toThrow();
  } finally {
    if (timeout) clearTimeout(timeout);
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
