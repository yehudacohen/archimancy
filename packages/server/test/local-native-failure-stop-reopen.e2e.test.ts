// Opt-in real Local run: an application that FAILS after Ready keeps its stores and can be reopened.
// Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_FAILURE_STOP_REOPEN_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-failure-stop-reopen.e2e.test.ts -- --config vitest.e2e.config.ts
// After Ready an object is stored. The application's HTTP process is then killed under a 1 ms recovery budget, so the
// confirmed recovery cannot complete and the controller fails. Its teardown stops the processes and keeps the
// retain-policy stores; the authority records a stopped frontier whose completed stop is marked afterFailure (not a
// refused frontier). A new controller opened as `retained` reopens the same stores and the object is still there.
// The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_FAILURE_STOP_REOPEN_LIVE === '1';
// Second opt-in case (same command, ARCHIMANCY_LOCAL_NATIVE_DEGRADED_MEMBER_LIVE=1): the HTTP process is killed and a
// foreign listener holds its port, so every recovery restart exits before Ready. The controller degrades that member,
// keeps the application (its stores) up and retries with back-off; once the port is free it is Ready again, the
// object written before is still served, and a stop then a retained reopen keep the same stores.
const degradedEnabled = process.env.ARCHIMANCY_LOCAL_NATIVE_DEGRADED_MEMBER_LIVE === '1';
const context = 'orbstack';
const docker = async (args: readonly string[]) => (await exec('docker', ['--context', context, ...args], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();

async function freePorts(count: number): Promise<number[]> {
  const listeners = Array.from({ length: count }, () => createServer());
  try {
    return await Promise.all(listeners.map(listener => new Promise<number>((accept, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address();
        if (!address || typeof address === 'string') reject(new Error('Fixture port unavailable'));
        else accept(address.port);
      });
    })));
  } finally {
    await Promise.all(listeners.map(listener => new Promise<void>(accept => listener.close(() => accept()))));
  }
}

/** The maintained HTTP migration fixture plus retain-policy object storage and two object routes. */
async function authorApplication(input: { readonly application: string; readonly image: string; readonly postgresPort: number;
  readonly container: string; readonly volume: string; readonly bucket: string; readonly sourceRoot: string }) {
  const fixtures = resolve('packages/compiler/test/fixtures');
  let source = await readFile(join(fixtures, 'native-local-http-migration.ts'), 'utf8');
  const replace = (old: string, next: string) => {
    if (!source.includes(old)) throw new Error(`Delete-policy fixture seam is missing: ${old.slice(0, 60)}`);
    source = source.replace(old, next);
  };
  replace('import { app,', 'import { ObjectStorage, app,');
  replace("context: 'inert-daemon'", `context: ${JSON.stringify(context)}`);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the fixture's source expression without evaluating it.
  replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(input.image));
  replace('port: 25439', `port: ${input.postgresPort}`);
  replace("'inert-http-db'", JSON.stringify(input.container));
  replace("'inert-http-data'", JSON.stringify(input.volume));
  replace("application.profile('local', profile => {", `const objects = ObjectStorage.s3({ bucket: ${JSON.stringify(input.bucket)}, region: 'us-east-1',
  ownership: 'direct-provisioned', retention: 'retain', forcePathStyle: true,
  credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'fixture-objects', namespace: 'default' },
  provisioning: { kind: 'local-s3' } });
application.provide(ObjectStorage, objects);
application.profile('local', profile => {
  profile.provide(ObjectStorage, objects);`);
  replace("application.http('api').post('ping'", "const api = application.http('api');\nexport const Ping = api.post('ping'");
  replace('export const composition = application.composition;', `export const Artifacts = application.objectStore('artifacts', { mode: 'immutable', maxObjectBytes: 4096,
  contentTypes: ['text/plain'], deletion: 'retained' });
export const PutArtifact = api.post('put-artifact', '/object-put', {
  input: type({ key: 'string', value: 'string' }), output: type({ stored: 'boolean' }),
}, async ({ input }) => { await Artifacts.put({ key: input.key, body: input.value, contentType: 'text/plain' }); return { stored: true }; }).public();
export const GetArtifact = api.post('get-artifact', '/object-get', {
  input: type({ key: 'string' }), output: type({ value: 'string' }),
}, async ({ input }) => { const body = await Artifacts.get(input.key); return { value: body ? new TextDecoder().decode(body) : '' }; }).public();
export const composition = application.composition;`);
  source = source.replaceAll('native-http-application', input.application);
  await cp(join(fixtures, 'native-local-http-after.sql'), join(input.sourceRoot, 'native-local-http-after.sql'));
  await cp(join(fixtures, 'native-local-http-migrations'), join(input.sourceRoot, 'native-local-http-migrations'), { recursive: true });
  return source;
}

it.skipIf(!enabled)('keeps the stores of an application that fails after Ready and reopens them retained', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const image = digest.includes('/') ? digest : `docker.io/library/${digest}`;
  // typecast: freePorts(1) resolves exactly one port.
  const [postgresPort] = await freePorts(1) as [number];
  const suffix = randomUUID().slice(0, 10);
  const application = `native-failure-reopen-${suffix}`, container = `archimancy-failure-reopen-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-failure-reopen-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.failure-reopen-live-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image, postgresPort, container, volume,
    bucket: `failure-reopen-${suffix}`, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-failure-stop-reopen', root, sourceRoot }));
  const inspect = async (phase: string) => {
    const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: `fixture-reader:${phase}` });
    try { return await inspector.read('development'); } finally { inspector.close(); }
  };
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const start = async (phase: 'fresh' | 'retained') => {
    controller = await openApiLocalNativeOperationController({ ...configuration, environment: phase, apiOwner: `fixture:${application}:${phase}`,
      // A recovery attempt this short cannot complete, so a confirmed process failure ends the application.
      ...(phase === 'fresh' ? { recoveryHostPolicy: { attemptTimeoutMs: 1 } } : {}) });
    await controller.admit();
    const ready = await controller.startApplication();
    expect(ready).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    const host = ready.endpoints?.find(endpoint => endpoint.origin.startsWith('http'));
    if (!host) throw new Error('The application must report its host endpoint');
    return host.origin;
  };
  const call = async (origin: string, path: string, body: object) => {
    const response = await fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json();
  };
  const failures: unknown[] = [];
  const eventContainers = new Set<string>(), eventVolumes = new Set<string>();
  try {
    const first = await start('fresh');
    for (const event of (await inspect('fresh'))?.selection.managedEventLogs ?? []) {
      eventContainers.add(event.physical.containerName); eventVolumes.add(event.physical.volumeName);
    }
    expect(await call(first, '/object-put', { key: 'before-failure', value: 'kept across the failure' })).toEqual({ stored: true });
    // Fail the application after Ready: kill its HTTP process; recovery cannot finish inside 1 ms.
    const running = (await inspect('ready'))?.applicationExecution?.processes ?? [];
    expect(running.length).toBeGreaterThan(0);
    const failed = controller?.failed;
    for (const process of running) { try { globalThis.process.kill(process.pid, 'SIGKILL'); } catch { /* already gone */ } }
    const failure = await Promise.race([failed, new Promise((_, reject) => setTimeout(() => reject(new Error('the controller did not fail')), 300_000))]);
    expect(failure).toBeTruthy();
    // The failed application left a reopenable stop, not a refused frontier.
    expect((await inspect('failed'))?.applicationExecution).toMatchObject({ state: 'stopped', processes: [],
      completedStop: { afterFailure: true, teardown: expect.anything() } });
    try { await controller?.close(); } catch { /* the failure is the close's answer too */ }
    controller = undefined;
    const second = await start('retained');
    // The retain-policy object storage and database were kept: the object written before the failure is still there.
    expect(await call(second, '/object-get', { key: 'before-failure' })).toEqual({ value: 'kept across the failure' });
    expect(await call(second, '/ping', {})).toEqual({ message: 'generated application is running' });
    console.info(JSON.stringify({ fixture: 'local-native-failure-stop-reopen', passed: true }));
  } catch (cause) { failures.push(cause); }
  if (controller) {
    try { await controller.stopApplication(); } catch (cause) { failures.push(cause); }
    try { await controller.close(); } catch (cause) { failures.push(cause); }
  }
  // This run alone owns names carrying its random suffix; it removes exactly those.
  try {
    const containers = (await docker(['container', 'ls', '--all', '--format', '{{.Names}}'])).split('\n').filter(name => name.includes(suffix));
    for (const name of new Set([container, ...containers, ...eventContainers])) {
      if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]);
    }
    const volumes = (await docker(['volume', 'ls', '--format', '{{.Name}}'])).split('\n').filter(name => name.includes(suffix));
    for (const name of new Set([volume, ...volumes, ...eventVolumes])) {
      if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]);
    }
  } catch (cause) { failures.push(cause); }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Failure-stop reopen run and cleanup failed.', { cause: failures[0] });
}, 900_000);

it.skipIf(!degradedEnabled)('degrades a member whose recovery restarts cannot become ready, keeps the application up and reopens it', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const image = digest.includes('/') ? digest : `docker.io/library/${digest}`;
  // typecast: freePorts(1) resolves exactly one port.
  const [postgresPort] = await freePorts(1) as [number];
  const suffix = randomUUID().slice(0, 10);
  const application = `native-degraded-${suffix}`, container = `archimancy-degraded-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-degraded-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.degraded-live-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image, postgresPort, container, volume,
    bucket: `degraded-${suffix}`, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}`,
    recoveryHostPolicy: { attemptTimeoutMs: 600_000, memberRetryInitialDelayMs: 1000, memberRetryMaximumDelayMs: 4000 } };
  console.info(JSON.stringify({ fixture: 'local-native-degraded-member', root, sourceRoot }));
  const inspect = async (phase: string) => {
    const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: `fixture-reader:${phase}` });
    try { return await inspector.read('development'); } finally { inspector.close(); }
  };
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const start = async (phase: 'fresh' | 'retained') => {
    controller = await openApiLocalNativeOperationController({ ...configuration, environment: phase, apiOwner: `fixture:${application}:${phase}` });
    await controller.admit();
    const ready = await controller.startApplication();
    expect(ready).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    const host = ready.endpoints?.find(endpoint => endpoint.origin.startsWith('http'));
    if (!host) throw new Error('The application must report its host endpoint');
    return host.origin;
  };
  const call = async (origin: string, path: string, body: object) => {
    const response = await fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json();
  };
  const failures: unknown[] = [];
  const eventContainers = new Set<string>(), eventVolumes = new Set<string>();
  let squatter: Server | undefined;
  try {
    const first = await start('fresh');
    for (const event of (await inspect('fresh'))?.selection.managedEventLogs ?? []) {
      eventContainers.add(event.physical.containerName); eventVolumes.add(event.physical.volumeName);
    }
    expect(await call(first, '/object-put', { key: 'before-degraded', value: 'kept while degraded' })).toEqual({ stored: true });
    const running = (await inspect('ready'))?.applicationExecution?.processes ?? [];
    const http = running.find(process => new URL(process.healthUrl).origin === first);
    if (!http) throw new Error('The HTTP process must be in the Ready record');
    let failed = false; void controller?.failed.then(() => { failed = true; }, () => { failed = true; });
    // Kill the HTTP process and hold its port with a listener that never answers: each restart exits before Ready.
    globalThis.process.kill(http.pid, 'SIGKILL');
    const port = Number(new URL(http.healthUrl).port);
    const held = createServer(socket => { socket.on('error', () => {}); });
    squatter = held;
    for (let attempt = 0; ; attempt++) {
      try { await new Promise<void>((accept, reject) => { held.once('error', reject); held.listen(port, '127.0.0.1', () => { held.off('error', reject); accept(); }); }); break; }
      catch (cause) { if (attempt > 200) throw cause; await new Promise(done => setTimeout(done, 5)); }
    }
    const deadline = Date.now() + 600_000;
    let status = await controller?.status();
    while ((status?.recoveryObservation?.degraded?.[0]?.failedAttempts ?? 0) < 2) {
      if (Date.now() > deadline || failed) throw new Error(`The member was not degraded twice: ${JSON.stringify(status)}`);
      await new Promise(done => setTimeout(done, 500));
      status = await controller?.status();
    }
    console.info(JSON.stringify({ fixture: 'local-native-degraded-member', degraded: status?.recoveryObservation?.degraded }));
    expect(status).toMatchObject({ phase: 'blocked', applicationState: 'updating', code: 'LOCAL_APPLICATION_MEMBER_DEGRADED',
      recoveryObservation: { scope: { kind: 'host', nodeId: http.nodeId }, degraded: [{ nodeId: http.nodeId }] } });
    expect(failed).toBe(false);
    // Free the port: the next retry starts the member and the application is whole again.
    await new Promise<void>(accept => held.close(() => accept())); squatter = undefined;
    while ((await controller?.status())?.applicationState !== 'ready') {
      if (Date.now() > deadline || failed) throw new Error('The degraded member did not return to Ready');
      await new Promise(done => setTimeout(done, 500));
    }
    expect(failed).toBe(false);
    const recovered = (await controller?.status())?.endpoints?.find(endpoint => endpoint.origin.startsWith('http'))?.origin;
    if (!recovered) throw new Error('The recovered application must report its host endpoint');
    expect(await call(recovered, '/object-get', { key: 'before-degraded' })).toEqual({ value: 'kept while degraded' });
    expect(await controller?.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    expect((await inspect('stopped'))?.applicationExecution).toMatchObject({ state: 'stopped', processes: [], completedStop: { teardown: expect.anything() } });
    await controller?.close(); controller = undefined;
    const second = await start('retained');
    expect(await call(second, '/object-get', { key: 'before-degraded' })).toEqual({ value: 'kept while degraded' });
    console.info(JSON.stringify({ fixture: 'local-native-degraded-member', passed: true }));
  } catch (cause) { failures.push(cause); }
  if (squatter) await new Promise<void>(accept => squatter?.close(() => accept()));
  if (controller) {
    try { await controller.stopApplication(); } catch (cause) { failures.push(cause); }
    try { await controller.close(); } catch (cause) { failures.push(cause); }
  }
  // This run alone owns names carrying its random suffix; it removes exactly those.
  try {
    const containers = (await docker(['container', 'ls', '--all', '--format', '{{.Names}}'])).split('\n').filter(name => name.includes(suffix));
    for (const name of new Set([container, ...containers, ...eventContainers])) {
      if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]);
    }
    const volumes = (await docker(['volume', 'ls', '--format', '{{.Name}}'])).split('\n').filter(name => name.includes(suffix));
    for (const name of new Set([volume, ...volumes, ...eventVolumes])) {
      if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]);
    }
  } catch (cause) { failures.push(cause); }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Degraded-member run and cleanup failed.', { cause: failures[0] });
}, 1_500_000);
