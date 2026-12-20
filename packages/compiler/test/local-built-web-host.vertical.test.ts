import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { ApplicationGraph } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { archimancyVite } from '@archimancy/vite';
import { build as viteBuild } from 'vite';
import { expect, it } from 'vitest';
import { emitGeneratedLocalApplicationHost } from '../src/application-host/local.js';
import { captureLocalApplicationWebArtifact, withCapturedLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';
import { localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

it('retains the actual built web entrypoint and its files instead of omitting or substituting the host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-built-web-'));
  const output = join(root, 'compiled', 'application-host');
  const entry = 'import { value } from "./chunk.mjs"; export const webApplication = value;';
  const chunk = 'export const value = "actual-built-application"; console.log(value);';
  const artifacts = [
    { path: 'server/index.mjs', bytes: Buffer.byteLength(entry), digest: sha(entry) },
    { path: 'server/chunk.mjs', bytes: Buffer.byteLength(chunk), digest: sha(chunk) },
  ];
  const graph: ApplicationGraph = {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'built-web' },
    nodes: [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
      interface: 'ApplicationHost', implementation: 'managed-application-host',
      config: { host: { kind: 'managed-application-host', port: 3000 } } }],
    edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
  try {
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(root, 'dist/server/server'), { recursive: true });
    await writeFile(join(root, 'dist/server/server/index.mjs'), entry);
    await writeFile(join(root, 'dist/server/server/chunk.mjs'), chunk);
    const manifest = { queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: 'dist/server',
      target: 'server', digest: `sha256:${sha(JSON.stringify(artifacts))}`,
      entrypoint: 'server/index.mjs', artifacts,
    };
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify(manifest));
    const identity = await localApplicationRuntimeSourceIdentity(graph, join(root, 'app.ts'));
    const emitted = await emitGeneratedLocalApplicationHost({ graph, entrypoint: join(root, 'app.ts'), outDir: output });
    if (!emitted) throw new Error('Built web ApplicationHost was omitted.');
    expect(emitted.readiness).toEqual({ path: '/__archimancy/v1/readyz', port: 3000 });
    expect(emitted.privateConfigurationDelivery).toBe('environment');
    expect(emitted.listenerHandoff).toBeUndefined();
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ ...manifest, listenerHandoff: 'loopback-http' }));
    const captureWithHandoff = await captureLocalApplicationWebArtifact(join(root, 'app.ts'));
    expect(captureWithHandoff?.listenerHandoff).toBe('loopback-http');
    expect(await localApplicationRuntimeSourceIdentity(graph, join(root, 'app.ts'))).not.toBe(identity);
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify(manifest));
    expect(await readFile(join(output, 'context/server/index.mjs'), 'utf8')).toBe(entry);
    expect(await readFile(join(output, 'context/server/chunk.mjs'), 'utf8')).toBe(chunk);
    const source = await readFile(emitted.source, 'utf8');
    expect(source).toContain('context/server/index.mjs');
    expect(source).not.toContain('generatedLocalApplicationHostSource');
    expect(source).not.toContain("from '@hono/node-server'");
    expect(emitted.digest).toBe(`sha256:${sha(source)}`);
    const execute = promisify(execFile);
    const environment = { HOST: '127.0.0.1', PORT: '3000' };
    expect((await execute(process.execPath, [emitted.source], { timeout: 5_000, env: environment })).stdout)
      .toBe('actual-built-application\n');
    await expect(execute(process.execPath, [emitted.source], { timeout: 5_000, env: {} }))
      .rejects.toThrow('explicit loopback HOST');
    await writeFile(join(output, 'context/server/chunk.mjs'), 'throw new Error("unverified built code executed");');
    await expect(execute(process.execPath, [emitted.source], { timeout: 5_000, env: environment }))
      .rejects.toThrow('Local web artifact');
    // The actual artifact, not a standalone gateway, is the source authority.
    await writeFile(join(root, 'dist/server/server/chunk.mjs'), chunk.replace('actual-built-application', 'mutant-built-application'));
    await expect(emitGeneratedLocalApplicationHost({ graph, entrypoint: join(root, 'app.ts'), outDir: output }))
      .rejects.toThrow('digest');
    const replacement = 'export const value = "updated-build";';
    await writeFile(join(root, 'dist/server/server/chunk.mjs'), replacement);
    const nextArtifacts = [artifacts[0], { path: 'server/chunk.mjs', bytes: Buffer.byteLength(replacement), digest: sha(replacement) }];
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({
      ...manifest, artifacts: nextArtifacts, digest: `sha256:${sha(JSON.stringify(nextArtifacts))}`,
    }));
    expect(await localApplicationRuntimeSourceIdentity(graph, join(root, 'app.ts'))).not.toBe(identity);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('emits the scoped compilation snapshot bytes, not a later build generation on disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-built-web-snapshot-'));
  const output = join(root, 'compiled', 'application-host');
  const entrypoint = join(root, 'app.ts');
  const graph: ApplicationGraph = {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'built-web-snapshot' },
    nodes: [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
      interface: 'ApplicationHost', implementation: 'managed-application-host',
      config: { host: { kind: 'managed-application-host', port: 3000 } } }, {
      id: 'objectStore.artifacts', kind: 'objectStore', name: 'artifacts', stability: 'experimental',
      provider: { interface: 'ObjectStorage', nodeId: 'provider.ObjectStorage' }, objectMode: 'immutable',
      maxObjectBytes: 1024, contentTypes: ['text/plain'],
      browserAccess: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 },
      integrity: 'sha256', credentials: 'server-only', deletion: 'explicit',
    }, { id: 'provider.IdentityProvider', kind: 'provider', name: 'IdentityProvider', stability: 'experimental',
      interface: 'IdentityProvider', implementation: 'identity-provider', config: { identity: { authenticationSource: 'async () => undefined' } },
    }],
    edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
  const publish = async (code: string) => {
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(root, 'dist/server/server'), { recursive: true });
    await writeFile(join(root, 'dist/server/server/index.mjs'), code);
    const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(code), digest: sha(code) }];
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: 'dist/server', target: 'server',
      digest: `sha256:${sha(JSON.stringify(artifacts))}`, entrypoint: 'server/index.mjs', artifacts }));
  };
  const first = 'export const webApplication = "generation-a";';
  const second = 'export const webApplication = "generation-b";';
  try {
    await publish(first);
    const snapshot = await captureLocalApplicationWebArtifact(entrypoint);
    if (!snapshot) throw new Error('Missing captured web generation');
    // A complete, valid later generation is on disk when the host is emitted.
    await publish(second);
    const emitted = await withCapturedLocalApplicationWebArtifact(entrypoint, snapshot,
      () => emitGeneratedLocalApplicationHost({ graph, entrypoint, outDir: output }));
    expect(await readFile(join(output, 'context/server/index.mjs'), 'utf8')).toBe(first);
    expect(emitted.consumed).toBe(true);
    expect(emitted.result?.executionNodeIds).toEqual(['objectStore.artifacts', 'provider.IdentityProvider']);
    // A scope for another entrypoint, or one whose snapshot had no web build, never falls back to disk.
    await expect(withCapturedLocalApplicationWebArtifact(join(root, 'other.ts'), snapshot,
      () => emitGeneratedLocalApplicationHost({ graph, entrypoint, outDir: output })))
      .rejects.toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH');
    await expect(withCapturedLocalApplicationWebArtifact(entrypoint, undefined,
      () => emitGeneratedLocalApplicationHost({ graph, entrypoint, outDir: output })))
      .rejects.toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_MISSING');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures browser assets alongside server output while preserving their relative layout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-web-layout-'));
  const server = 'export const server = true;';
  const css = 'body { color: rebeccapurple; }';
  try {
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(root, '.output/server'), { recursive: true });
    await mkdir(join(root, '.output/public'), { recursive: true });
    await writeFile(join(root, '.output/server/index#.mjs'), server);
    await writeFile(join(root, '.output/public/app.css'), css);
    for (const [target, output, path, content] of [
      ['server', '.output/server', 'index#.mjs', server],
      ['browser', '.output/public', 'app.css', css],
    ]) {
      if (!target || !output || !path || content === undefined) throw new Error('Missing fixture file.');
      const artifacts = [{ path, bytes: Buffer.byteLength(content), digest: sha(content) }];
      await writeFile(join(root, `.archimancy/web-artifacts/${target}.json`), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
        apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output, target,
        digest: `sha256:${sha(JSON.stringify(artifacts))}`, ...(target === 'server' ? { entrypoint: path } : {}), artifacts,
      }));
    }
    const captured = await captureLocalApplicationWebArtifact(join(root, 'app.ts'));
    expect(captured?.entrypoint).toBe('server/index#.mjs');
    expect(captured?.files.map(({ path }) => path)).toEqual(['server/index#.mjs', 'public/app.css']);
    if (!captured) throw new Error('Missing captured web build.');
    const browserManifest = join(root, '.archimancy/web-artifacts/browser.json');
    await rm(browserManifest);
    expect((await captureLocalApplicationWebArtifact(join(root, 'app.ts')))?.identity).not.toBe(captured.identity);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('coalesces the real producer layout where server inventory already contains the browser subtree, without accepting conflicts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-web-overlap-'));
  const server = 'export const actualServer = true;';
  const css = 'body { color: rebeccapurple; }';
  const serverArtifact = { path: 'server/index.mjs', bytes: Buffer.byteLength(server), digest: sha(server) };
  const shared = { path: 'public/app.css', bytes: Buffer.byteLength(css), digest: sha(css) };
  const browserArtifact = { ...shared, path: 'app.css' };
  try {
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(root, '.output/server'), { recursive: true });
    await mkdir(join(root, '.output/public'), { recursive: true });
    await writeFile(join(root, '.output/server/index.mjs'), server);
    await writeFile(join(root, '.output/public/app.css'), css);
    const manifest = (target: 'server' | 'browser', output: string, artifacts: readonly typeof shared[]) => ({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output, target,
      ...(target === 'server' ? { entrypoint: serverArtifact.path } : {}), artifacts,
      digest: `sha256:${sha(JSON.stringify(artifacts))}`,
    });
    const serverPath = join(root, '.archimancy/web-artifacts/server.json');
    const browserPath = join(root, '.archimancy/web-artifacts/browser.json');
    await writeFile(serverPath, JSON.stringify(manifest('server', '.output', [shared, serverArtifact])));
    await writeFile(browserPath, JSON.stringify(manifest('browser', '.output/public', [browserArtifact])));
    const captured = await captureLocalApplicationWebArtifact(join(root, 'app.ts'));
    expect(captured?.files.map(file => file.path)).toEqual(['public/app.css', 'server/index.mjs']);
    expect(captured?.entrypoint).toBe('server/index.mjs');
    await writeFile(browserPath, JSON.stringify(manifest('browser', '.output/public', [
      { ...browserArtifact, digest: sha('conflicting-browser-build') },
    ])));
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('conflicting');
    await writeFile(browserPath, JSON.stringify(manifest('browser', '.output/public', [browserArtifact])));
    await writeFile(serverPath, JSON.stringify(manifest('server', '.output', [shared, shared, serverArtifact])));
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('duplicate');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([false, true])('serves the captured Vite SSR application with a generated gateway: %s', async (withGateway) => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-built-host-'));
  const entrypoint = join(root, 'application.ts');
  const application = withGateway ? entrypoint : resolve('packages/compiler/test/fixtures/local-built-web-application.ts');
  const marker = 'actual-authored-vite-ssr-application';
  const challenge = 'neutral-fixture-readiness';
  const checkHeader = 'x-archimancy-local-listener-check';
  let child: ChildProcess | undefined;
  let closed: Promise<number | null> | undefined;
  let childDeadline: ReturnType<typeof setTimeout> | undefined;
  const reservation = createServer();
  await new Promise<void>((done, fail) => { reservation.once('error', fail); reservation.listen(0, '127.0.0.1', done); });
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture listener port.');
  const port = address.port;
  await new Promise<void>((done, fail) => reservation.close(error => error ? fail(error) : done()));
  try {
    if (withGateway) {
      await symlink(resolve('node_modules'), join(root, 'node_modules'));
      await writeFile(application, `import { app, IdentityProvider } from '@archimancy/archimancy';
const application = app('built-web-fixture');
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
export const composition = application.composition;
`);
    } else await symlink(application, entrypoint);
    await writeFile(join(root, 'browser.ts'), 'import "./style.css"; export const browser = true;');
    await writeFile(join(root, 'style.css'), 'body { color: rebeccapurple; }');
    await viteBuild({ root, configFile: false, envFile: false, envDir: false, logLevel: 'silent',
      plugins: [archimancyVite({ application, compositionName: 'composition' })],
      build: { outDir: '.output/public', rollupOptions: { input: join(root, 'browser.ts') } },
    });
    const browser: { readonly artifacts: readonly { readonly path: string }[] } =
      JSON.parse(await readFile(join(root, '.archimancy/web-artifacts/browser.json'), 'utf8'));
    const css = browser.artifacts.find(file => file.path.endsWith('.css'));
    if (!css) throw new Error('Real browser build omitted its stylesheet.');
    const builtCss = await readFile(join(root, '.output/public', css.path), 'utf8');
    await writeFile(join(root, 'server.mjs'), `import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
${withGateway ? "import { handleArchimancyRequest } from './.archimancy/generated/gateway.generated.ts';" : ''}
let requests = 0;
const server = createServer(async (request, response) => {
  if (request.url === '/__archimancy/v1/readyz') {
    ${withGateway ? `const reply = await handleArchimancyRequest(new Request('http://localhost' + request.url, { headers: request.headers }));
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    response.end(await reply.text());` : `response.end(${JSON.stringify(marker)});`}
  }
  else if (request.url === ${JSON.stringify('/' + css.path)}) response.end(await readFile(new URL(${JSON.stringify('../public/' + css.path)}, import.meta.url)));
  else response.end(${JSON.stringify('<html><body>' + marker + '</body></html>')});
  if (++requests === ${withGateway ? 4 : 3}) server.close();
});
server.listen(Number(process.env.PORT), process.env.HOST);
process.once('SIGTERM', () => server.close());
`);
    await viteBuild({ root, configFile: false, envFile: false, envDir: false, logLevel: 'silent',
      plugins: [archimancyVite({ application, compositionName: 'composition',
        serverArtifact: { outputDirectory: '.output', entrypoint: 'server/index.mjs' } })],
      build: { ssr: join(root, 'server.mjs'), outDir: '.output/server',
        rollupOptions: { output: { entryFileNames: 'index.mjs' } } },
    });
    const graph: ApplicationGraph = {
      apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'built-web-fixture' },
      nodes: [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
        interface: 'ApplicationHost', implementation: 'managed-application-host',
        config: { host: { kind: 'managed-application-host', port } } }],
      edges: [], providerRequirements: [], providerBindings: [],
      compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
    };
    const host = await emitGeneratedLocalApplicationHost({ graph, entrypoint, outDir: join(root, 'compiled/application-host') });
    if (!host) throw new Error('Real Vite host omitted.');
    expect(host.readiness.port).toBe(port);
    expect(host.listenerHandoff).toBe(withGateway ? 'loopback-http' : undefined);
    child = spawn(process.execPath, [host.source], { env: { HOST: '127.0.0.1', PORT: String(port),
      ...(withGateway ? { ARCHIMANCY_LOCAL_LISTENER_CHECK: challenge } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    childDeadline = setTimeout(() => {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 10_000);
    childDeadline.unref();
    let errors = '';
    child.stderr?.on('data', bytes => { errors += String(bytes); });
    let spawnError: unknown;
    child.once('error', error => { spawnError = error; });
    closed = new Promise(done => child?.once('close', code => done(code)));
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (spawnError || child.exitCode !== null) throw new Error(`Authored SSR application exited before readiness: ${errors}`, { cause: spawnError });
      try {
        const response = await fetch(base + host.readiness.path, { signal: AbortSignal.timeout(500), headers: { [checkHeader]: challenge } });
        const body = await response.text();
        ready = response.ok && (withGateway ? response.headers.get(checkHeader) === challenge : body === marker);
      } catch { /* Only bounded connection startup is retried. */ }
      if (ready) break;
      await delay(20);
    }
    expect(ready).toBe(true);
    if (withGateway) {
      const publicReadiness = await fetch(base + host.readiness.path, { signal: AbortSignal.timeout(1_000) });
      expect(publicReadiness.status).toBe(200);
      expect(publicReadiness.headers.get(checkHeader)).toBeNull();
      await publicReadiness.body?.cancel();
    }
    expect(await (await fetch(base, { signal: AbortSignal.timeout(1_000) })).text()).toContain(marker);
    expect(await (await fetch(base + '/' + css.path, { signal: AbortSignal.timeout(1_000) })).text()).toBe(builtCss);
    expect(await closed).toBe(0);
  } finally {
    if (child?.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (closed) await closed;
    if (childDeadline) clearTimeout(childDeadline);
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('refuses missing inventory entries, unsafe paths and symlinked manifests before copying', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-web-refusal-'));
  try {
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(root, 'dist'), { recursive: true });
    const path = join(root, '.archimancy/web-artifacts/server.json');
    const artifact = { path: 'index.mjs', bytes: 0, digest: sha('') };
    const manifest = { queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', target: 'server', output: 'dist',
      digest: `sha256:${sha(JSON.stringify([artifact]))}`, entrypoint: 'missing.mjs', artifacts: [artifact] };
    await writeFile(path, JSON.stringify(manifest));
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('entrypoint');
    for (const file of ['../outside', '/outside', '.env', '.env.private', 'nested/.env', 'folder\\outside']) {
      const artifacts = [{ ...artifact, path: file }];
      await writeFile(path, JSON.stringify({ ...manifest, entrypoint: file, artifacts,
        digest: `sha256:${sha(JSON.stringify(artifacts))}` }));
      await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('inventory');
    }
    await rm(path);
    const inertManifest = join(root, 'inert-manifest.json');
    await writeFile(inertManifest, JSON.stringify(manifest));
    await symlink(inertManifest, path);
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow();
    await rm(path);
    const execute = promisify(execFile);
    await execute('/usr/bin/mkfifo', [path], { timeout: 1_000 });
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('bounded regular file');
    await rm(path);
    const regularManifest = { ...manifest, entrypoint: 'index.mjs' };
    await writeFile(path, JSON.stringify(regularManifest));
    await execute('/usr/bin/mkfifo', [join(root, 'dist/index.mjs')], { timeout: 1_000 });
    await expect(captureLocalApplicationWebArtifact(join(root, 'app.ts'))).rejects.toThrow('byte size');
  } finally { await rm(root, { recursive: true, force: true }); }
});
