import { bindApplicationLocalPrivateCredentials, readApplicationLocalPrivateCredentials } from '../src/local-application-private-credentials.js';
// Real protected source reader, nominal compiler proofs, Alchemy state/provider and neutral child.
// SQL/Docker/currentness storage are not exercised; currentness is a counted test callback.
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ConfigProvider from 'effect/ConfigProvider';
import { expect, it, vi } from 'vitest';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { nativePrivateCredentialFixture } from '../../deployment-compiler/test/fixtures/native-private-credential-fixture.js';
import { issueApplicationLocalPrivateCredentials } from '../../deployment-compiler/src/local-private-credentials.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { generatedNativePrivateCredentialReaderSource } from '../../compiler/src/pipeline/generated-native-private-credential-reader.js';
import { applicationProcessesFromCompiledRuntime, applicationProcessProvider } from '../src/application-process-resource.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';
import { captureLocalProtectedCredentialFile, captureLocalProtectedCredentialSource, localProtectedCredentialFileEntry } from '../src/local-protected-credential-source.js';

const tracked = vi.hoisted(() => ({ source: '', spawns: 0 }));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    if (Array.isArray(args[1]) && args[1].includes(tracked.source)) tracked.spawns++;
    return actual.spawn(...args);
  };
  return { ...actual, spawn };
});
async function harness(bytes: string, mutateAfterFirstResolution = false, entryFile?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-redaction-')));
  await chmod(root, 0o700);
  const path = join(root, 'credential'); await writeFile(path, entryFile ?? bytes, { mode: 0o600, flag: 'wx' });
  const reference = { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'token' } as const;
  // An application-owned member reads entry NEUTRAL_PROVIDER_TOKEN of an env-format file.
  const captured = entryFile === undefined ? await captureLocalProtectedCredentialSource({ path, reference })
    : localProtectedCredentialFileEntry(await captureLocalProtectedCredentialFile({ path }), { reference, entry: 'NEUTRAL_PROVIDER_TOKEN' });
  const f = entryFile === undefined ? nativePrivateCredentialFixture({ noDependency: true })
    : nativePrivateCredentialFixture({ noDependency: true, lifecycle: 'application', explicitNamespace: false, environment: 'NEUTRAL_PROVIDER_TOKEN' });
  const proof = issueApplicationLocalPrivateCredentials({ selection: f.selection, implementationId: f.member.id,
    ...(entryFile === undefined ? {} : { namespace: 'neutral-private-system' }) });
  if (!proof) throw new Error('Missing genuine private credential proof');
  const identity = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (!identity) throw new Error('Missing selected credential receiver');
  const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing loopback port');
  const port = address.port; await new Promise<void>((resolve, reject) => reservation.close(cause => cause ? reject(cause) : resolve()));
  const sourcePath = join(root, 'native-credential.mjs');
  const source = `import http from 'node:http';
function watchPrivateProviderFile() {}
${generatedNativePrivateCredentialReaderSource()}
const raw = await requiredNativePrivateProviderCredential(${JSON.stringify(reference)});
if (process.env.token !== undefined || process.env.accessToken !== undefined) throw new Error('Private credential entered environment');
const trimmed = raw.trim(), noBom = raw.replace(/^\\uFEFF/u, '');
const lines = raw.split(/\\r\\n|[\\r\\n]/u).map(line=>line.trim()).filter(Boolean);
process.stdout.write('RAW:'+raw+':RAW_END\\n');
process.stderr.write('TRIM:'+trimmed+':TRIM_END\\n');
process.stdout.write('BOM:'+noBom+':BOM_END\\n');
for (const line of lines) {
 process.stdout.write('LINE:'+line+':LINE_END\\n');
 process.stderr.write('SPLIT:'+line.slice(0,7));
 await new Promise(resolve=>setTimeout(resolve,25));
 process.stderr.write(line.slice(7)+':SPLIT_END\\n');
}
process.stdout.write('LAYOUT:  words\\tseparated  end\\n');
const server=http.createServer((_req,res)=>{res.writeHead(200);res.end('ready');});
server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
  await writeFile(sourcePath, source, { mode: 0o600, flag: 'wx' });
  const artifact: ApplicationRuntimeArtifact = { nodeId: identity.id, name: 'neutral-native-credential', role: 'http',
    source: sourcePath, digest: `sha256:${createHash('sha256').update(source).digest('hex')}`,
    executionNodeIds: [identity.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port } };
  const workloads = compileLocalRuntimeWorkloadContributions({ graph: f.graph, plan: f.plan,
    requirements: f.compiled.artifact, requirementsDigest: f.compiled.digest, privateCredentials: [proof], privateCredentialSelection: f.selection,
    artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port }], executable: process.execPath, cwd: root });
  const current = vi.fn(async () => {}), records: { channel: string; message: string }[] = [];
  await bindApplicationLocalPrivateCredentials(workloads, [captured]);
  const environment = createLocalApplicationEnvironment(new Map(), new Map(), new Map(), (compiled, nodeId) =>
    readApplicationLocalPrivateCredentials(compiled, nodeId, current));
  environment.select(workloads);
  let resolutions = 0;
  const provider = applicationProcessProvider({ assertCurrent: current,
    environment: async props => {
      const values = await environment.resolve(props);
      resolutions++;
      if (mutateAfterFirstResolution && resolutions === 1) await writeFile(path, 'changed-between-config-and-start');
      return values;
    }, redactedValues: props => environment.redactedValues(props),
    diagnostic: record => records.push(record) });
  const options = { name: 'neutral-native-redaction', stage: 'local', providers: provider, assertCurrent: current,
    runtime: { state: applicationAlchemyState({ root: join(root, 'state') }), configuration: ConfigProvider.fromUnknown({}), dev: true } };
  tracked.source = sourcePath; tracked.spawns = 0;
  return { root, path, sourcePath, workloads, environment, current, records, options };
}

it('redacts raw trimmed BOM and line token forms on actual child stdout stderr and split writes', async () => {
  const first = 'neutral-first-private-token', second = 'neutral-second-private-token';
  const bytes = '\uFEFF  '+first+'  \r\n  \r\n\t\r\n  '+second+'  \n';
  const f = await harness(bytes);
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const processes = await stack.apply(applicationProcessesFromCompiledRuntime(f.workloads, {}));
      expect(Object.values(processes)).toHaveLength(1);
      await vi.waitFor(() => {
        const stdout = f.records.filter(record => record.channel === 'stdout').map(record => record.message).join('');
        const stderr = f.records.filter(record => record.channel === 'stderr').map(record => record.message).join('');
        expect(stdout).toContain('RAW:'); expect(stdout).toContain(':RAW_END');
        expect(stdout).toContain('BOM:'); expect(stdout).toContain(':BOM_END');
        expect(stdout).toContain('LAYOUT:  words\tseparated  end');
        expect(stdout.match(/LINE:\[REDACTED\]:LINE_END/gu)).toHaveLength(2);
        expect(stderr).toContain('TRIM:'); expect(stderr).toContain(':TRIM_END');
        expect(stderr.match(/SPLIT:\[REDACTED\]:SPLIT_END/gu)).toHaveLength(2);
        expect(stdout+stderr).not.toContain(first); expect(stdout+stderr).not.toContain(second);
      }, { timeout: 10_000 });
      expect(f.current).toHaveBeenCalled(); expect(tracked.spawns).toBe(1);
      const process = f.workloads.processes[0]; if (!process) throw new Error('Missing process');
      const env = await f.environment.resolve(process.props);
      expect(JSON.stringify(env)).not.toContain(first); expect(JSON.stringify(env)).not.toContain(second);
      expect(process.props.environmentNames).not.toContain('token');
    });
    expect(f.records.map(record=>record.message).join('')).not.toContain(first);
    expect(f.records.map(record=>record.message).join('')).not.toContain(second);
  } finally { tracked.source = ''; await rm(f.root, { recursive: true, force: true }); }
}, 20_000);

it('refuses changed Root credential custody before the actual child can spawn', async () => {
  const f = await harness('neutral-root-read-failure\n');
  try {
    await writeFile(f.path, 'changed-neutral-source');
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(applicationProcessesFromCompiledRuntime(f.workloads, {}))))
      .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_READ_INVALID');
    expect(tracked.spawns).toBe(0);
    expect(f.records).toEqual([]);
  } finally { tracked.source = ''; await rm(f.root, { recursive: true, force: true }); }
});

it('rechecks protected custody after successful configuration resolution and before child spawn', async () => {
  const f = await harness('neutral-pre-spawn-token\n', true);
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(applicationProcessesFromCompiledRuntime(f.workloads, {}))))
      .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_READ_INVALID');
    expect(f.current).toHaveBeenCalled();
    expect(tracked.spawns).toBe(0);
    expect(f.records).toEqual([]);
  } finally { tracked.source = ''; await rm(f.root, { recursive: true, force: true }); }
});

it('refuses whitespace-only credential contents before the actual child can spawn', async () => {
  const f = await harness('  \t\r\n\uFEFF  ');
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(applicationProcessesFromCompiledRuntime(f.workloads, {}))))
      .rejects.toThrow('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_EMPTY');
    expect(tracked.spawns).toBe(0);
    expect(f.records).toEqual([]);
  } finally { tracked.source = ''; await rm(f.root, { recursive: true, force: true }); }
});

it('redacts an application member entry credential on actual child output and never reads the undeclared entry', async () => {
  const declared = 'neutral-declared-entry-token', undeclared = 'neutral-undeclared-entry-token';
  const f = await harness(declared, false, `NEUTRAL_OTHER_TOKEN=${undeclared}\nNEUTRAL_PROVIDER_TOKEN="${declared}"\n`);
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(applicationProcessesFromCompiledRuntime(f.workloads, {}));
      await vi.waitFor(() => {
        const output = f.records.map(record => record.message).join('');
        expect(output).toContain('RAW:[REDACTED]:RAW_END');
        expect(output).not.toContain(declared);
        expect(output).not.toContain(undeclared);
      }, { timeout: 10_000 });
      const process = f.workloads.processes[0]; if (!process) throw new Error('Missing process');
      expect(f.environment.redactedValues(process.props)).toEqual({ [process.privateCredentials?.[0]?.implementationId + ':token']: declared });
      expect(JSON.stringify(await f.environment.resolve(process.props))).not.toContain(declared);
      expect(JSON.stringify(f.workloads)).not.toContain(declared);
    });
    expect(tracked.spawns).toBe(1);
  } finally { tracked.source = ''; await rm(f.root, { recursive: true, force: true }); }
}, 20_000);
