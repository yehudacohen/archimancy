import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { applicationSourceWorkspaceRoot } from '@archimancy/compiler';
import { prepareApplicationAuthorityPostgres, prepareApplicationOperationalObservationPostgres } from '@archimancy/operations';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Redacted from 'effect/Redacted';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { localRuntimeLaunchRestartIdentity } from '../../compiler/src/local-runtime-launch-identity.js';
import { createApiLocalNativeCompilerIssuer } from '../../server/src/local-native-compiler-issuer.js';
import { captureLocalNativeSourceRevision } from '../../server/src/local-native-source-revision.js';
import { applicationProcessProvider, applicationProcessesFromCompiledRuntime } from '../src/application-process-resource.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { keepLocalRuntimeLaunches } from '../src/local-postgres-fenced-execution.js';
import { applicationAlchemyState } from '../src/state.js';
import { localRuntimeRelocatedLaunchIds } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';

const postgresBinaries = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
const run = promisify(execFile);

async function startNeutralPostgres(root: string, binaries: string) {
  const data = join(root, 'pgdata');
  const pg = (name: string, args: string[]) => run(join(binaries, name), args, {
    timeout: 30_000, env: { PATH: binaries, LC_ALL: 'C' },
  });
  const reservation = createServer();
  const port = await new Promise<number>((resolvePort, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', () => {
      const address = reservation.address();
      reservation.close(() => {
        if (!address || typeof address === 'string') reject(new Error('Missing neutral database port'));
        else resolvePort(address.port);
      });
    });
  });
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  const close = async () => { await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']); };
  await pg('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -k '' -p ${port}`, '-w', 'start']);
  const system = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1 });
  try {
    await system`CREATE DATABASE archimancy`;
    await system.end();
    const admin = postgres({ host: '127.0.0.1', port, database: 'archimancy', user: 'postgres', max: 1 });
    return { port, admin, async close() { try { await admin.end(); } finally { await close(); } } };
  } catch (cause) {
    try { await system.end(); } finally { await close(); }
    throw cause;
  }
}

it.skipIf(!postgresBinaries)('rolls a dependency from a side installation while the sibling process keeps serving', async () => {
  if (!postgresBinaries) throw new Error('ARCHIMANCY_E2E_POSTGRES_BIN is required');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-side-revision-')));
  const installs = await mkdtemp(resolve('packages/e2e/test/fixtures/.api-side-revision-'));
  const issuer = createApiLocalNativeCompilerIssuer({
    operationId: 'development', application: 'native-http-application',
    entrypoint: join(installs, 'original', 'app.ts'), compositionName: 'composition', profile: 'local',
    privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {},
    environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'old-state.json')],
  });
  let database: Awaited<ReturnType<typeof startNeutralPostgres>> | undefined;
  try {
    const template = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
    const source = "import { message } from 'neutral-local-revision';\n"
      + template.replace("'generated application is running'", 'message')
        .replace('export const composition', `export const SiblingPing = application.http('sibling').post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'neutral-stable-sibling' })).public();
export const composition`);
    for (const [name, version] of [['original', '1.0.0'], ['candidate', '2.0.0']] as const) {
      const workspace = join(installs, name);
      const dependency = join(workspace, 'node_modules', 'neutral-local-revision');
      await mkdir(dependency, { recursive: true });
      await writeFile(join(workspace, 'app.ts'), source);
      await writeFile(join(workspace, 'package.json'), JSON.stringify({
        name: 'neutral-side-revision', dependencies: { 'neutral-local-revision': version },
      }));
      await writeFile(join(workspace, 'bun.lock'), JSON.stringify({
        lockfileVersion: 1, workspaces: { '': { dependencies: { 'neutral-local-revision': version } } },
        packages: { 'neutral-local-revision': [`neutral-local-revision@${version}`, '', {}] },
      }));
      await writeFile(join(dependency, 'package.json'), JSON.stringify({
        name: 'neutral-local-revision', version, type: 'module', exports: './index.mjs',
      }));
      await writeFile(join(dependency, 'index.mjs'), `export const message = 'neutral-dependency-${version}';`);
    }
    const beforeExecution = (await issuer.issue('development'))?.compilerExecution;
    const before = beforeExecution?.workloads;
    if (!before || !beforeExecution) throw new Error('Missing incumbent side installation');
    const workloadProcess = (workloads: typeof before, nodeId: string) => {
      const found = workloads.processes.find(value => value.artifact.nodeId === nodeId);
      if (!found) throw new Error('Missing compiled HTTP workload');
      return found;
    };
    const serving = workloadProcess(before, 'server.api');
    const sibling = workloadProcess(before, 'server.sibling');
    const assertCurrent = async () => {};
    let current = before;
    database = await startNeutralPostgres(root, postgresBinaries);
    const { port, admin } = database;
    await prepareApplicationAuthorityPostgres(admin);
    await prepareApplicationOperationalObservationPostgres(admin);
    const role = 'archimancy_runtime';
    const binding = applicationLocalPostgresRuntimeBindingCapability({
      hostname: '127.0.0.1', port, role, connection: Redacted.make(`postgresql://${role}@127.0.0.1:${port}/archimancy`),
    });
    const bindings = new Map(before.connections.map(connection => [connection.implementationId, binding]));
    const environment = createLocalApplicationEnvironment(bindings, new Map(), new Map(), undefined,
      { root: join(root, 'state'), application: 'native-http-application', profile: 'local' });
    environment.select(current);
    const roles = new Set([role, ...[...bindings.keys()].flatMap(id => environment.workloadRoles(before, id).map(value => value.role))]);
    for (const name of roles) {
      await admin`CREATE ROLE ${admin(name)} LOGIN`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${admin(name)}`;
    }
    const providers = applicationProcessProvider({ assertCurrent, environment: environment.resolve,
      restartIdentity: props => localRuntimeLaunchRestartIdentity(current, props), diagnostic: () => {} });
    const providerOutputs = Object.fromEntries(before.processes.flatMap(process => process.dependencyNodeIds)
      .filter(id => !id.startsWith('runtime:')).map(id => [id, 'neutral-provider-ready']));
    const ping = async (healthUrl: string) => {
      const result = await fetch(new URL('/ping', healthUrl), {
        method: 'POST', body: '{}', signal: AbortSignal.timeout(5_000),
        headers: { 'content-type': 'application/json', 'x-native-test-identity': 'native-user', 'idempotency-key': randomUUID() },
      });
      expect(result.status).toBe(200);
      return result.json();
    };
    await withConfiguredApplicationAlchemyStack({ name: 'neutral-prepared-workloads', stage: 'local', providers,
      runtime: { state: applicationAlchemyState({ root: join(root, 'test-state') }), configuration: ConfigProvider.fromUnknown({}), dev: true },
      assertCurrent }, async stack => {
      const incumbent = await stack.apply(applicationProcessesFromCompiledRuntime(before, providerOutputs));
      expect(await ping(serving.props.healthUrl)).toMatchObject({ message: 'neutral-dependency-1.0.0' });
      const prepared = await captureLocalNativeSourceRevision(join(installs, 'candidate', 'app.ts'), applicationSourceWorkspaceRoot);
      const afterExecution = (await issuer.issue('development', prepared))?.compilerExecution;
      const after = afterExecution?.workloads;
      if (!after || !afterExecution) throw new Error('Missing compiled side installation');
      const candidate = workloadProcess(after, 'server.api');
      const candidateSibling = workloadProcess(after, 'server.sibling');
      expect(afterExecution.selectedPlan).toEqual(beforeExecution.selectedPlan);
      expect(after.requirementsDigest).toBe(before.requirementsDigest);
      expect(candidate.props.configurationDigest).not.toBe(serving.props.configurationDigest);
      expect(candidateSibling.props.sourceArtifact.digest).toBe(sibling.props.sourceArtifact.digest);
      expect(candidateSibling.props.configurationDigest).toBe(sibling.props.configurationDigest);
      expect(candidateSibling.props.sourceArtifact.path).not.toBe(sibling.props.sourceArtifact.path);
      expect(candidate.props.healthUrl).toBe(serving.props.healthUrl);
      expect(await ping(serving.props.healthUrl)).toMatchObject({ message: 'neutral-dependency-1.0.0' });
      await prepared.assertCurrent();
      // The controller keeps running launches whose candidate differs only by
      // the generation location of byte-identical artifacts.
      expect(localRuntimeRelocatedLaunchIds(before, after)).toEqual([sibling.nodeId]);
      const kept = keepLocalRuntimeLaunches(before, after, new Set(localRuntimeRelocatedLaunchIds(before, after)));
      expect(workloadProcess(kept, 'server.sibling').props).toEqual(sibling.props);
      expect(workloadProcess(kept, 'server.api').props).toEqual(candidate.props);
      current = kept;
      environment.select(after);
      const updated = await stack.apply(applicationProcessesFromCompiledRuntime(kept, providerOutputs));
      expect(updated[serving.nodeId]?.pid).not.toBe(incumbent[serving.nodeId]?.pid);
      expect(await ping(candidate.props.healthUrl)).toMatchObject({ message: 'neutral-dependency-2.0.0' });
      expect(await ping(sibling.props.healthUrl)).toMatchObject({ message: 'neutral-stable-sibling' });
      expect(updated[sibling.nodeId]).toEqual(incumbent[sibling.nodeId]);
    });
  } finally {
    try { await issuer.close(); }
    finally {
      try { await database?.close(); }
      finally {
        await rm(installs, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    }
  }
}, 240_000);
