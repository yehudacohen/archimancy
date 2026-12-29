import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { captureApiLocalNativeProtectedCredentialSource, openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('gives a feed worker the protected credential of the private provider its source adapter reaches', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-protected-feed-')));
  let issuer: ReturnType<typeof createApiLocalNativeCompilerIssuer> | undefined;
  try {
    await chmod(root, 0o700); const path = join(root, 'credential');
    await writeFile(path, 'neutral-private-byte-value\n', { mode: 0o600, flag: 'wx' });
    const source = await captureApiLocalNativeProtectedCredentialSource({ path,
      reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'accessToken' } });
    const privateArtifactRoot = join(root, 'artifacts');
    await mkdir(privateArtifactRoot, { mode: 0o700 });
    const options = { operationId: 'development', application: 'native-protected-feed',
      entrypoint: resolve('packages/server/test/fixtures/local-native-protected-credential-feed-app.ts'), compositionName: 'composition',
      profile: 'local', privateArtifactRoot, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: { NEUTRAL_POSTGRES_CONTEXT: 'inert-daemon', NEUTRAL_RECORD_ENDPOINT: 'https://records.invalid/', NEUTRAL_RECORD_PARTITION: 'neutral-partition' },
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] };
    issuer = createApiLocalNativeCompilerIssuer({ ...options, environment: 'fresh' });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing actual protected-input workloads: ' + JSON.stringify(issued).slice(0, 1500));
    expect(issuer.protectedCredentialStatus()).toEqual([{ reference: source.reference, state: 'pending' }]);
    await expect(issuer.prepareApplicationStart(workloads)).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING');
    issuer.bindProtectedCredentialSources([source]);
    expect(issuer.protectedCredentialStatus()).toEqual([{ reference: source.reference, state: 'bound' }]);
    await issuer.prepareApplicationStart(workloads);
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    const process = workloads.processes.find(value => value.artifact.nodeId === 'feed.neutral.records.v1');
    if (!process) throw new Error('Missing feed worker');
    expect(process.privateCredentials).toEqual([expect.objectContaining({ aliases: ['accessToken'] })]);
    expect(JSON.stringify(issued)).not.toContain('neutral-private-byte-value');
    expect(process.props.environmentNames).not.toContain('accessToken');
    const generated = gunzipSync(await readFile(join(dirname(process.artifact.source), 'feed-worker.generated.ts.gz'))).toString('utf8');
    expect(generated).toContain('requiredNativePrivateProviderCredential');
    expect(generated).toContain('createPrivateProviderPostgresFromEnvironment');
    expect(generated).toContain('const rawFetch = create_fetch(sourceBindings);');
    expect(generated).toContain('fetch: (...args: Parameters<typeof rawFetch>) => withApplicationProviderBindings(sourceBindings, () => rawFetch(...args)),');
    expect(generated).not.toContain('neutral-private-byte-value');
  } finally {
    await issuer?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

// Opt-in real Local run, under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_PROTECTED_FEED_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-protected-credential-feed.vertical.test.ts
// The authenticated route polls the feed; the feed worker's source adapter calls the provider-private operation,
// which its selected runtime constructs from the protected credential. The test removes its containers, volumes and roots.
const live = process.env.ARCHIMANCY_LOCAL_NATIVE_PROTECTED_FEED_LIVE === '1';
const exec = promisify(execFile);
const docker = async (args: readonly string[]) => (await exec('docker', ['--context', 'orbstack', ...args], { timeout: 60_000 })).stdout.trim();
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

it.skipIf(!live)('polls a feed on a real Local run through its bound provider-private operation and protected credential', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The orbstack Docker context needs the postgres:17-alpine image');
  const suffix = randomUUID().slice(0, 12);
  const application = `native-protected-feed-${suffix}`, container = `archimancy-protected-feed-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-protected-feed-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.protected-feed-live-'));
  // typecast: freePorts(2) resolves exactly two ports.
  const [postgresPort, hostPort] = await freePorts(2) as [number, number];
  let source = await readFile(resolve('packages/server/test/fixtures/local-native-protected-credential-feed-app.ts'), 'utf8');
  const replace = (old: string, next: string) => {
    if (!source.includes(old)) throw new Error(`Protected feed fixture seam is missing: ${old}`);
    source = source.replace(old, next);
  };
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the fixture's source expression without evaluating it.
  replace("`postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(digest.includes('/') ? digest : `docker.io/library/${digest}`));
  replace('port: 25442', `port: ${postgresPort}`);
  replace("'neutral-private-feed-db'", JSON.stringify(container));
  replace("'neutral-private-feed-data'", JSON.stringify(volume));
  replace("ApplicationHost.managed({ name: 'neutral-protected-feed-host' })", `ApplicationHost.managed({ name: 'neutral-protected-feed-host', port: ${hostPort} })`);
  source = source.replaceAll('native-protected-feed', application);
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, source, { flag: 'wx', mode: 0o600 });
  await chmod(root, 0o700);
  const path = join(root, 'credential');
  await writeFile(path, 'neutral-private-byte-value\n', { mode: 0o600, flag: 'wx' });
  const credential = await captureApiLocalNativeProtectedCredentialSource({ path,
    reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'accessToken' } });
  const stateRoot = join(root, 'authority');
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot, privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: { NEUTRAL_POSTGRES_CONTEXT: 'orbstack', NEUTRAL_RECORD_ENDPOINT: 'https://records.invalid/', NEUTRAL_RECORD_PARTITION: 'neutral-partition' },
    environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}`,
    };
  console.info(JSON.stringify({ fixture: 'local-native-protected-credential-feed', root, sourceRoot, container, volume }));
  const eventLogs = new Map<string, string>();
  const failures: unknown[] = [];
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  try {
    controller = await openApiLocalNativeOperationController(configuration);
    expect(await controller.admit()).toMatchObject({ protectedCredentials: [{ reference: credential.reference, state: 'pending' }] });
    await expect(controller.startApplication()).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING');
    controller.bindProtectedCredentialSources([credential]);
    expect(await controller.startApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    const inspector = await openLocalNativeAtomicOperationStore(stateRoot, { application, operationId: 'development', apiOwner: 'fixture-reader' });
    try {
      for (const event of (await inspector.read('development'))?.selection.managedEventLogs ?? []) eventLogs.set(event.physical.containerName, event.physical.volumeName);
    } finally { inspector.close(); }
    const poll = async () => {
      const response = await fetch(`http://127.0.0.1:${hostPort}/records-poll`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' } });
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    // The first page comes from the bound operation of the selected runtime, built with the protected credential.
    expect(await poll()).toEqual({ handled: 1, pages: 1, cursor: 'after-start' });
    expect(await poll()).toEqual({ handled: 1, pages: 1, cursor: 'after-start' });
    // A source adapter's shape violation is a typed route refusal naming the feed, action and rule, without the data.
    const broken = await fetch(`http://127.0.0.1:${hostPort}/broken-poll`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' } });
    const refused = await broken.text();
    expect(broken.status, refused).toBe(502);
    expect(JSON.parse(refused)).toEqual({ error: 'feed_refused',
      refusal: { feed: 'neutral.broken.v1', action: 'poll', rule: 'poll.fetch returns { items, cursor?, more? } or { reset }' } });
    expect(refused).not.toContain('neutral-private-value');
    expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
  } catch (cause) { failures.push(cause); }
  try { await controller?.close(); } catch (cause) { failures.push(cause); }
  // This test alone owns these exact names; it removes them, never by prefix.
  for (const name of [container, ...eventLogs.keys()]) {
    try { if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]); }
    catch (cause) { failures.push(cause); }
  }
  for (const name of [volume, ...eventLogs.values()]) {
    try { if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]); }
    catch (cause) { failures.push(cause); }
  }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Protected feed run and cleanup failed.', { cause: failures[0] });
}, 900_000);
