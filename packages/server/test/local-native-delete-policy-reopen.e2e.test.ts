// Opt-in real Local run: start, stop and start again an application whose object storage has the delete policy.
// Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_DELETE_POLICY_REOPEN_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-delete-policy-reopen.e2e.test.ts -- --config vitest.e2e.config.ts
// The stop completes with a retained-stop record even though one volume is delete-policy; the second start reopens
// the retained database and event log and recreates the object storage empty, with its bucket, so a fresh put works.
// The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_DELETE_POLICY_REOPEN_LIVE === '1';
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

/** The maintained HTTP migration fixture plus delete-policy object storage and two object routes. */
async function authorApplication(input: { readonly application: string; readonly image: string; readonly postgresPort: number;
  readonly container: string; readonly volume: string; readonly bucket: string; readonly sourceRoot: string }) {
  const fixtures = resolve('packages/compiler/test/fixtures');
  let source = await readFile(join(fixtures, 'native-local-http-migration.ts'), 'utf8');
  const legacy = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  const identity = legacy.slice(legacy.indexOf('const authenticate ='), legacy.indexOf('const database ='));
  const replace = (old: string, next: string) => {
    if (!source.includes(old)) throw new Error(`Delete-policy fixture seam is missing: ${old.slice(0, 60)}`);
    source = source.replace(old, next);
  };
  replace('application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));', identity);
  replace('import { app,', 'import { ObjectStorage, app,');
  replace("context: 'inert-daemon'", `context: ${JSON.stringify(context)}`);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the fixture's source expression without evaluating it.
  replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(input.image));
  replace('port: 25439', `port: ${input.postgresPort}`);
  replace("'inert-http-db'", JSON.stringify(input.container));
  replace("'inert-http-data'", JSON.stringify(input.volume));
  replace("application.profile('local', profile => {", `const objects = ObjectStorage.s3({ bucket: ${JSON.stringify(input.bucket)}, region: 'us-east-1',
  ownership: 'direct-provisioned', retention: 'delete', forcePathStyle: true,
  credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'fixture-objects', namespace: 'default' },
  provisioning: { kind: 'local-s3' } });
application.provide(ObjectStorage, objects);
application.profile('local', profile => {
  profile.provide(IdentityProvider, identity);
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

it.skipIf(!enabled)('stops and reopens an application with delete-policy object storage, recreating it empty', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const image = digest.includes('/') ? digest : `docker.io/library/${digest}`;
  // typecast: freePorts(1) resolves exactly one port.
  const [postgresPort] = await freePorts(1) as [number];
  const suffix = randomUUID().slice(0, 10);
  const application = `native-delete-reopen-${suffix}`, container = `archimancy-delete-reopen-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-delete-reopen-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.delete-reopen-live-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image, postgresPort, container, volume,
    bucket: `delete-reopen-${suffix}`, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-delete-policy-reopen', root, sourceRoot }));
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
  try {
    const first = await start('fresh');
    for (const event of (await inspect('fresh'))?.selection.managedEventLogs ?? []) {
      eventContainers.add(event.physical.containerName); eventVolumes.add(event.physical.volumeName);
    }
    expect(await call(first, '/object-put', { key: 'before-stop', value: 'kept only until stop' })).toEqual({ stored: true });
    expect(await call(first, '/object-get', { key: 'before-stop' })).toEqual({ value: 'kept only until stop' });
    expect(await controller?.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    // The stop is a completed, reopenable stop although the object storage volume is delete-policy.
    expect((await inspect('stopped'))?.applicationExecution).toMatchObject({ state: 'stopped', completedStop: { teardown: expect.anything() } });
    await controller?.close();
    controller = undefined;
    const second = await start('retained');
    // Delete-policy data is gone; the bucket is recreated, so writes succeed again.
    expect(await call(second, '/object-get', { key: 'before-stop' })).toEqual({ value: '' });
    expect(await call(second, '/object-put', { key: 'after-reopen', value: 'new' })).toEqual({ stored: true });
    expect(await call(second, '/object-get', { key: 'after-reopen' })).toEqual({ value: 'new' });
    expect(await call(second, '/ping', {})).toEqual({ message: 'generated application is running' });
    console.info(JSON.stringify({ fixture: 'local-native-delete-policy-reopen', passed: true }));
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
  if (failures.length > 1) throw new AggregateError(failures, 'Delete-policy reopen run and cleanup failed.', { cause: failures[0] });
}, 900_000);
