// Neutral application-owned provider credentials read from one protected
// env-format file by entry name. Real public authoring/selection, metadata
// capture and the Root reader; temp files only, no provider/SQL/listener effects.
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it } from 'vitest';
import { bindApplicationLocalPrivateCredentials, readApplicationLocalPrivateCredentials } from '../../deployment-alchemy/src/local-application-private-credentials.js';
import { createLocalApplicationEnvironment } from '../../deployment-alchemy/src/local-application-environment.js';
import { assertLocalProtectedCredentialFile, captureLocalProtectedCredentialFile,
  localProtectedCredentialFileEntry, readLocalProtectedCredentialSource,
  type LocalProtectedCredentialReference } from '../../deployment-alchemy/src/local-protected-credential-source.js';
import { applicationLocalPrivateRuntimeRefusals } from '../src/implementation-contributions.js';
import { issueApplicationLocalPrivateCredentials,
  validateApplicationLocalPrivateCredentials } from '../src/local-private-credentials.js';
import { applicationLocalRuntimePrivateCredentialProofs, compileLocalRuntimeWorkloadContributions } from '../src/local-runtime-workload-contributions.js';
import { config, defineApplicationProviderRuntime, IdentityProvider, secret } from '../../archimancy/src/index.js';
import { nativePrivateCredentialFixture as fixture } from './fixtures/native-private-credential-fixture.js';

const declaredValue = 'neutral-declared-entry-value';
const undeclaredValue = 'neutral-undeclared-entry-value';
const namespace = 'neutral-private-system';
const reference: LocalProtectedCredentialReference = Object.freeze({ apiVersion: 'v1', kind: 'Secret', namespace,
  name: 'neutral-provider-token', key: 'token' });
const owned: string[] = [];
afterEach(async () => { for (const root of owned.splice(0)) await rm(root, { recursive: true, force: true }); });

async function credentialFile(contents: string, options: { mode?: number; parentMode?: number } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-application-credential-file-')));
  owned.push(root); await chmod(root, options.parentMode ?? 0o700);
  const path = join(root, 'credentials.env');
  await writeFile(path, contents, { mode: 0o600, flag: 'wx' });
  if (options.mode !== undefined) await chmod(path, options.mode);
  return { root, path };
}
const declaredFile = () => credentialFile(`# neutral credentials\nexport NEUTRAL_PROVIDER_TOKEN="${declaredValue}"\n\nNEUTRAL_OTHER_TOKEN=${undeclaredValue}\n`);
function applicationMember() {
  return fixture({ lifecycle: 'application', explicitNamespace: false, environment: 'NEUTRAL_PROVIDER_TOKEN', noDependency: true });
}
function issue(f: ReturnType<typeof fixture>, withNamespace = true) {
  return issueApplicationLocalPrivateCredentials({ selection: f.selection, implementationId: f.member.id,
    ...(withNamespace ? { namespace } : {}) });
}
function assertNoValue(value: unknown) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  expect(serialized).not.toContain(declaredValue);
  expect(serialized).not.toContain(undeclaredValue);
}

it('declares a secret.env credential on an application member and reads exactly that entry through an issued proof', async () => {
  const f = applicationMember(), file = await declaredFile();
  expect(f.runtime.credentials).toEqual([{ alias: 'token', secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-provider-token' },
    key: 'token', source: { kind: 'hostEnvironment', name: 'NEUTRAL_PROVIDER_TOKEN' } }]);
  // Without a proof the application member is refused, not started without its credential.
  expect(applicationLocalPrivateRuntimeRefusals(f.plan).get(f.member.id)).toEqual(['privateRuntime=credential-source-missing']);
  const captured = await captureLocalProtectedCredentialFile({ path: file.path });
  const source = localProtectedCredentialFileEntry(captured, { reference, entry: 'NEUTRAL_PROVIDER_TOKEN' });
  expect(localProtectedCredentialFileEntry(captured, { reference, entry: 'NEUTRAL_PROVIDER_TOKEN' })).toBe(source);
  const proof = issue(f);
  if (!proof) throw new Error('Missing application credential proof');
  expect(proof.slots).toEqual([{ alias: 'token', reference, entry: 'NEUTRAL_PROVIDER_TOKEN' }]);
  expect(applicationLocalPrivateRuntimeRefusals(f.plan, [proof]).has(f.member.id)).toBe(false);
  expect(validateApplicationLocalPrivateCredentials(proof, { ...f.context, namespace })).toBe(proof);
  expect(() => validateApplicationLocalPrivateCredentials(proof, f.context)).toThrow('NAMESPACE_REQUIRED');
  expect(() => issue(f, false)).toThrow('NAMESPACE_REQUIRED');
  expect(await readLocalProtectedCredentialSource(source, async () => {})).toBe(declaredValue);
  for (const value of [proof, f.plan, f.graph, f.runtime, f.compiled.artifact, captured, source]) assertNoValue(value);
});

it('projects the credential only into the workload that constructs the member and keeps values out of workload data', async () => {
  const f = applicationMember(), file = await declaredFile();
  const captured = await captureLocalProtectedCredentialFile({ path: file.path });
  const proof = issue(f);
  if (!proof) throw new Error('Missing application credential proof');
  const identity = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  const database = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (!identity || !database) throw new Error('Missing selected provider receivers');
  const artifacts: ApplicationRuntimeArtifact[] = [identity, database].map(node => ({ nodeId: node.id,
    name: node.id, role: 'http', source: '/private/inert/credential-receiver.mjs', digest: `sha256:${'c'.repeat(64)}`,
    executionNodeIds: [node.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } }));
  const input = { graph: f.graph, plan: f.plan, requirements: f.compiled.artifact, requirementsDigest: f.compiled.digest,
    artifacts, executable: process.execPath, cwd: '/private/inert',
    ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 25440 + index })) };
  // Without the proof the constructing workload is not lowered at all.
  expect(() => compileLocalRuntimeWorkloadContributions(input)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, privateCredentials: [proof], privateCredentialSelection: f.selection });
  const reached = workloads.processes.find(entry => entry.artifact.nodeId === identity.id);
  const untouched = workloads.processes.find(entry => entry.artifact.nodeId === database.id);
  if (!reached || !untouched) throw new Error('Missing generated metadata processes');
  expect(reached.privateCredentials).toEqual([{ implementationId: f.member.id, runtimeDigest: proof.runtimeDigest,
    proofDigest: digestApplicationDeploymentValue(proof), aliases: ['token'] }]);
  expect(untouched.privateCredentials).toBeUndefined();
  expect(applicationLocalRuntimePrivateCredentialProofs(workloads, untouched.nodeId)).toEqual([]);
  expect(reached.props.environmentNames).not.toContain('NEUTRAL_PROVIDER_TOKEN');
  assertNoValue(workloads);
  const wrongEntry = localProtectedCredentialFileEntry(captured, { reference, entry: 'NEUTRAL_OTHER_TOKEN' });
  await expect(bindApplicationLocalPrivateCredentials(workloads, [wrongEntry])).rejects.toThrow('SOURCE_ENTRY_MISMATCH');
  await bindApplicationLocalPrivateCredentials(workloads, [], captured);
  const environment = createLocalApplicationEnvironment(new Map(), new Map(), new Map(), (compiled, nodeId) =>
    readApplicationLocalPrivateCredentials(compiled, nodeId, async () => {}));
  environment.select(workloads);
  assertNoValue(await environment.resolve(reached.props));
  // Only the declared entry is registered for log redaction; the other entry is never read.
  expect(environment.redactedValues(reached.props)).toEqual({ [f.member.id + ':token']: declaredValue });
  await environment.resolve(untouched.props);
  expect(environment.redactedValues(untouched.props)).toEqual({});
});

it('refuses wrong file custody, a missing or repeated entry and a malformed line with typed codes that carry no value', async () => {
  const world = await credentialFile(`NEUTRAL_PROVIDER_TOKEN=${declaredValue}\n`, { mode: 0o644 });
  await expect(captureLocalProtectedCredentialFile({ path: world.path })).rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_FILE_MODE_INVALID');
  const shared = await credentialFile(`NEUTRAL_PROVIDER_TOKEN=${declaredValue}\n`, { parentMode: 0o755 });
  await expect(captureLocalProtectedCredentialFile({ path: shared.path })).rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_PARENT_INVALID');
  await expect(captureLocalProtectedCredentialFile({ path: join(shared.root, 'absent.env') })).rejects.toThrow();
  const privateRoot = await credentialFile('');
  await expect(captureLocalProtectedCredentialFile({ path: join(privateRoot.root, 'absent.env') }))
    .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_FILE_MISSING');
  await expect(captureLocalProtectedCredentialFile({ path: 'relative.env' })).rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_PATH_INVALID');
  const read = async (contents: string) => {
    const file = await credentialFile(contents);
    const source = localProtectedCredentialFileEntry(await captureLocalProtectedCredentialFile({ path: file.path }),
      { reference, entry: 'NEUTRAL_PROVIDER_TOKEN' });
    return readLocalProtectedCredentialSource(source, async () => {});
  };
  const refusal = async (contents: string, code: string) => {
    const error = await read(contents).then(() => undefined, (cause: unknown) => cause);
    if (!(error instanceof Error)) throw new Error('Expected a typed refusal');
    expect(error.message).toBe(code);
    assertNoValue(error.message); assertNoValue(String(error.stack));
  };
  await refusal(`NEUTRAL_OTHER_TOKEN=${undeclaredValue}\n`, 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_ENTRY_MISSING: NEUTRAL_PROVIDER_TOKEN');
  await refusal(`NEUTRAL_PROVIDER_TOKEN=${declaredValue}\nNEUTRAL_PROVIDER_TOKEN=${undeclaredValue}\n`,
    'LOCAL_PROTECTED_CREDENTIAL_SOURCE_ENTRY_DUPLICATE: NEUTRAL_PROVIDER_TOKEN');
  await refusal(`NEUTRAL_PROVIDER_TOKEN=${declaredValue}\n${undeclaredValue}\n`, 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_FORMAT_INVALID: line 2');
  await refusal(`NEUTRAL_OTHER_TOKEN=${undeclaredValue}\nNEUTRAL_PROVIDER_TOKEN=""\n`, 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_ENTRY_EMPTY: NEUTRAL_PROVIDER_TOKEN');
  expect(await read(`﻿# comment\r\nNEUTRAL_PROVIDER_TOKEN = '${declaredValue}'\r\n`)).toBe(declaredValue);
  // A changed file is a revoked observation, never a new generation.
  const changed = await declaredFile(), captured = await captureLocalProtectedCredentialFile({ path: changed.path });
  const source = localProtectedCredentialFileEntry(captured, { reference, entry: 'NEUTRAL_PROVIDER_TOKEN' });
  await writeFile(changed.path, `NEUTRAL_PROVIDER_TOKEN=${undeclaredValue}\n`);
  await expect(assertLocalProtectedCredentialFile(captured)).rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_CHANGED');
  await expect(readLocalProtectedCredentialSource(source, async () => {})).rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_READ_INVALID');
});

it('accepts only one required secret.env binding as a credential source', () => {
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing real identity guard');
  const declare = (source: unknown) => defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-source-shape', validate: accepts,
    // typecast: deliberately malformed authoring input; the runtime check must refuse it.
    credentials: { token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-provider-token' }, key: 'token', source } as never },
    construct: async () => { throw new Error('neutral-constructor-must-not-run'); },
  });
  for (const source of [secret.env.optional('NEUTRAL_PROVIDER_TOKEN'), config.env('NEUTRAL_PROVIDER_TOKEN'), { kind: 'hostEnvironment', name: 'NEUTRAL_PROVIDER_TOKEN' }]) {
    expect(() => declare(source)).toThrow('source must be one required secret.env(...) binding');
  }
  expect(() => declare(secret.env('NEUTRAL_PROVIDER_TOKEN'))).not.toThrow();
});
