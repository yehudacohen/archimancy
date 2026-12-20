// Opt-in real Local run of two applications whose HTTP hosts prefer the same port. Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_HOST_PORTS_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-concurrent-host-ports.e2e.test.ts -- --config vitest.e2e.config.ts
// Both start at once and both reach Ready: one keeps the preferred port, the other gets its own
// per-application placement and reports it in its Ready endpoints. A retained restart of the second, while
// the first still holds the port, gets the same placement. The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_HOST_PORTS_LIVE === '1';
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

/** The maintained HTTP migration fixture, with its host on the shared preferred port. */
async function authorApplication(input: { readonly application: string; readonly image: string; readonly postgresPort: number;
  readonly hostPort: number; readonly container: string; readonly volume: string; readonly sourceRoot: string }) {
  const fixtures = resolve('packages/compiler/test/fixtures');
  let source = await readFile(join(fixtures, 'native-local-http-migration.ts'), 'utf8');
  const legacy = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  const identity = legacy.slice(legacy.indexOf('const authenticate ='), legacy.indexOf('const database ='));
  const replace = (old: string, next: string) => {
    if (!source.includes(old)) throw new Error(`Host ports fixture seam is missing: ${old.slice(0, 60)}`);
    source = source.replace(old, next);
  };
  replace('application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));', identity);
  replace("application.profile('local', profile => {", "application.profile('local', profile => {\n  profile.provide(IdentityProvider, identity);");
  replace("ApplicationHost.managed({ name: 'native-migration-host' })", `ApplicationHost.managed({ name: 'native-migration-host', port: ${input.hostPort} })`);
  replace("application.http('api').post('ping'", "export const Ping = application.http('api').post('ping'");
  replace("context: 'inert-daemon'", `context: ${JSON.stringify(context)}`);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the fixture's source expression without evaluating it.
  replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(input.image));
  replace('port: 25439', `port: ${input.postgresPort}`);
  replace("'inert-http-db'", JSON.stringify(input.container));
  replace("'inert-http-data'", JSON.stringify(input.volume));
  source = source.replaceAll('native-http-application', input.application);
  await cp(join(fixtures, 'native-local-http-after.sql'), join(input.sourceRoot, 'native-local-http-after.sql'));
  await cp(join(fixtures, 'native-local-http-migrations'), join(input.sourceRoot, 'native-local-http-migrations'), { recursive: true });
  return source;
}

it.skipIf(!enabled)('starts two applications preferring one host port at once; both reach Ready on distinct, stable ports', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const image = digest.includes('/') ? digest : `docker.io/library/${digest}`;
  // typecast: freePorts(3) resolves exactly three ports.
  const [firstPostgres, secondPostgres, sharedPort] = await freePorts(3) as [number, number, number];
  const suffix = randomUUID().slice(0, 10);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-host-ports-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.host-ports-live-'));
  const apps = await Promise.all([['a', firstPostgres], ['b', secondPostgres]].map(async ([name, postgresPort]) => {
    const application = `native-ports-${name}-${suffix}`, container = `archimancy-ports-${name}-${suffix}`, volume = `${container}-data`;
    const appRoot = join(sourceRoot, String(name));
    await mkdir(appRoot, { recursive: true });
    const entrypoint = join(appRoot, 'app.ts');
    await writeFile(entrypoint, await authorApplication({ application, image, postgresPort: Number(postgresPort), hostPort: sharedPort,
      container, volume, sourceRoot: appRoot }), { flag: 'wx', mode: 0o600 });
    const state = join(root, String(name));
    const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
      operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
      stateRoot: join(state, 'authority'), privateArtifactRoot: join(state, 'artifacts'), releasedSnapshotRoot: join(state, 'released'),
      configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(state, 'legacy-state.json')], apiOwner: `fixture:${application}` };
    return { application, container, volume, configuration };
  }));
  console.info(JSON.stringify({ fixture: 'local-native-concurrent-host-ports', root, sourceRoot, sharedPort }));
  const controllers = new Map<string, Awaited<ReturnType<typeof openApiLocalNativeOperationController>>>();
  const eventLogs = new Map<string, string>();
  const failures: unknown[] = [];
  const start = async (app: (typeof apps)[number], phase: 'fresh' | 'retained') => {
    const controller = await openApiLocalNativeOperationController({ ...app.configuration, environment: phase, apiOwner: `fixture:${app.application}:${phase}` });
    controllers.set(app.application, controller);
    await controller.admit();
    const ready = await controller.startApplication();
    const inspector = await openLocalNativeAtomicOperationStore(app.configuration.stateRoot, { application: app.application, operationId: 'development', apiOwner: `fixture-reader:${phase}` });
    try {
      for (const event of (await inspector.read('development'))?.selection.managedEventLogs ?? []) eventLogs.set(event.physical.containerName, event.physical.volumeName);
    } finally { inspector.close(); }
    expect(ready).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    return ready.endpoints ?? [];
  };
  const ping = async (origin: string) => {
    const response = await fetch(`${origin}/ping`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' },
      body: '{}', signal: AbortSignal.timeout(15_000) });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toEqual({ message: 'generated application is running' });
  };
  try {
    // typecast: apps has exactly two entries.
    const [first, second] = apps as [(typeof apps)[number], (typeof apps)[number]];
    const endpoints = await Promise.all([start(first, 'fresh'), start(second, 'fresh')]);
    const portOf = (origin: string) => Number(new URL(origin).port);
    const keeper = endpoints.findIndex(list => list.some(endpoint => portOf(endpoint.origin) === sharedPort));
    expect(keeper).toBeGreaterThanOrEqual(0);
    const host = endpoints[keeper]?.find(endpoint => portOf(endpoint.origin) === sharedPort);
    const moved = endpoints[1 - keeper]?.find(endpoint => endpoint.nodeId === host?.nodeId);
    if (!host || !moved) throw new Error('Both applications must report their host endpoint');
    expect(endpoints[1 - keeper]?.some(endpoint => portOf(endpoint.origin) === sharedPort)).toBe(false);
    await ping(host.origin);
    await ping(moved.origin);
    // A retained restart of the moved application, while the other still holds the port, gets the same placement.
    // typecast: keeper is 0 or 1.
    const restarted = apps[1 - keeper] as (typeof apps)[number];
    const controller = controllers.get(restarted.application);
    expect(await controller?.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    await controller?.close();
    controllers.delete(restarted.application);
    const reopened = await start(restarted, 'retained');
    expect(reopened.find(endpoint => endpoint.nodeId === host.nodeId)?.origin).toBe(moved.origin);
    await ping(moved.origin);
    console.info(JSON.stringify({ fixture: 'local-native-concurrent-host-ports', passed: true, kept: host.origin, moved: moved.origin }));
  } catch (cause) { failures.push(cause); }
  for (const controller of controllers.values()) {
    try { await controller.stopApplication(); } catch (cause) { failures.push(cause); }
    try { await controller.close(); } catch (cause) { failures.push(cause); }
  }
  // This test alone owns these exact names; it removes them, never by prefix.
  for (const name of [...apps.map(app => app.container), ...eventLogs.keys()]) {
    try { if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]); }
    catch (cause) { failures.push(cause); }
  }
  for (const name of [...apps.map(app => app.volume), ...eventLogs.values()]) {
    try { if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]); }
    catch (cause) { failures.push(cause); }
  }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Host ports run and cleanup failed.', { cause: failures[0] });
}, 900_000);

