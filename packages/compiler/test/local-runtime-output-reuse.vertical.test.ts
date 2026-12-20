// Neutral emitted-container fixtures over real publication and workload lowering.
// No compiler worker, provider effects or running-process reuse is claimed here.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { issueApplicationLocalPrivateCredentials } from '../../deployment-compiler/src/local-private-credentials.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { nativePrivateCredentialFixture } from '../../deployment-compiler/test/fixtures/native-private-credential-fixture.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { assertLocalRuntimeOutputReuseCurrent, assertLocalRuntimeOutputReuseLifetime, createLocalRuntimeOutputReuseLifetime, resolveLocalRuntimeOutputReuse } from '../src/pipeline/local-runtime-output-reuse.js';

async function artifact(root: string, generation: string, name: string, source: string): Promise<ApplicationRuntimeArtifact> {
  const directory = join(root, generation, name); await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'runtime.mjs'); await writeFile(path, source, { mode: 0o600 });
  const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-layout', workloadName: name,
    role: 'http', artifactDir: directory, sourcePath: path, sourceDigest: digest, entrypoint: '/app/runtime.mjs',
    baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
  if (!/^sha256:[a-f0-9]{64}$/u.test(container.sourceDigest)) throw new Error('NEUTRAL_CONTAINER_IDENTITY_MISSING');
  // typecast: The real emitter's checked sha256 string is the contract discriminator.
  return { nodeId: 'server.' + name, name, role: 'http', source: path, digest, container: { ...container, sourceDigest: container.sourceDigest as `sha256:${string}` },
    executionNodeIds: ['server.' + name], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } };
}
function lower(root: string, prepared: Awaited<ReturnType<Awaited<ReturnType<typeof createLocalRuntimeOutputReuseLifetime>>['prepare']>>) {
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  return compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts: prepared.artifacts, cwd: root,
    artifactWorkingDirectories: prepared.workingDirectories,
    ports: prepared.artifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 + index })) });
}
it('preserves unchanged native process configuration across fresh generation paths and changes only the edited artifact', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-output-')));
  const lifetime = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'));
  try {
    const before = await lifetime.prepare([await artifact(root, 'before', 'alpha', "export const body='initial';"),
      await artifact(root, 'before', 'beta', "export const body='stable';")]);
    const after = await lifetime.prepare([await artifact(root, 'after', 'alpha', "export const body='updated';"),
      await artifact(root, 'after', 'beta', "export const body='stable';")]);
    const first = lower(root, before), second = lower(root, after);
    lifetime.bind(first, before); lifetime.bind(second, after);
    expect(before.artifacts[0]?.source).not.toBe(after.artifacts[0]?.source);
    expect(before.artifacts[1]?.source).toBe(after.artifacts[1]?.source);
    const select = (workloads: typeof first, name: string) => workloads.processes.find(value => value.artifact.nodeId === 'server.' + name)?.props;
    expect(select(first, 'beta')).toEqual(select(second, 'beta'));
    expect(select(first, 'alpha')?.configurationDigest).not.toBe(select(second, 'alpha')?.configurationDigest);
    expect(Object.isFrozen(before.artifacts[0])).toBe(true);
    expect(() => lifetime.bind(first, { ...before })).toThrow('UNISSUED');
    expect(() => lifetime.bind(structuredClone(first), before)).toThrow('UNISSUED');
    await rm(join(root, 'before'), { recursive: true }); await rm(join(root, 'after'), { recursive: true });
    await assertLocalRuntimeOutputReuseCurrent(first); await assertLocalRuntimeOutputReuseCurrent(second);
    await writeFile(after.artifacts[1]?.source ?? '', 'changed');
    await expect(assertLocalRuntimeOutputReuseCurrent(second)).rejects.toThrow('PLACEMENT_CHANGED');
  } finally { await lifetime.close(); await rm(root, { recursive: true, force: true }); }
});
it('keeps clean generation paths for location-dependent modules, captured hosts and non-HTTP families', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-output-fallback-')));
  const lifetime = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'));
  try {
    const source = await artifact(root, 'one', 'alpha', 'console.log(import.meta.url);');
    const captured = { ...await artifact(root, 'two', 'alpha', 'export const value=1;'), privateConfigurationDelivery: 'environment' as const };
    const worker = { ...await artifact(root, 'three', 'alpha', 'export const value=1;'), role: 'workflow' as const };
    const prepared = await lifetime.prepare([source, captured, worker]);
    expect(prepared.artifacts).toEqual([source, captured, worker]); expect(prepared.workingDirectories).toEqual([]);
    expect(() => assertLocalRuntimeOutputReuseLifetime({ ...lifetime })).toThrow('UNISSUED');
    await lifetime.close(); expect(() => assertLocalRuntimeOutputReuseLifetime(lifetime)).toThrow('UNISSUED');
    await expect(lifetime.prepare([source])).rejects.toThrow('UNISSUED');
  } finally { await lifetime.close(); await rm(root, { recursive: true, force: true }); }
});
it('defaults off and rejects a different host reuse policy', () => {
  expect(resolveLocalRuntimeOutputReuse()).toBeUndefined(); expect(resolveLocalRuntimeOutputReuse('eligible-http')).toBe('eligible-http');
  // typecast: Invalid privileged policy exercises refusal, not an application selector.
  expect(() => resolveLocalRuntimeOutputReuse('all' as 'eligible-http')).toThrow('POLICY_INVALID');
});

it('keeps genuinely lowered SecretRef receivers in their generation and refuses byte-only placement binding', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-private-output-')));
  const lifetime = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'));
  try {
    const f = nativePrivateCredentialFixture({ noDependency: true });
    const identity = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (!identity) throw new Error('NEUTRAL_IDENTITY_MISSING');
    const proof = issueApplicationLocalPrivateCredentials({ selection: f.selection, implementationId: f.member.id });
    if (!proof) throw new Error('NEUTRAL_CREDENTIAL_PROOF_MISSING');
    const original = { ...await artifact(root, 'generation', 'identity', 'export const value=1;'),
      nodeId: identity.id, executionNodeIds: [identity.id] };
    const lowerPrivate = (artifacts: readonly ApplicationRuntimeArtifact[], directories: readonly { artifactId: string; cwd: string }[] = []) =>
      compileLocalRuntimeWorkloadContributions({ graph: f.graph, plan: f.plan, requirements: f.compiled.artifact,
        requirementsDigest: f.compiled.digest, artifacts, executable: process.execPath, cwd: root,
        artifactWorkingDirectories: directories, privateCredentials: [proof], privateCredentialSelection: f.selection,
        ports: artifacts.map(value => ({ artifactId: applicationRuntimeArtifactId(value), port: 24394 })) });
    const originalWorkloads = lowerPrivate([original]);
    expect(originalWorkloads.processes[0]?.privateCredentials?.length).toBe(1);
    expect(() => lifetime.prepare([original], structuredClone(originalWorkloads))).toThrow('UNISSUED');
    const prepared = await lifetime.prepare([original], originalWorkloads);
    expect(prepared.artifacts[0]?.source).toBe(original.source);
    expect(prepared.workingDirectories).toEqual([]);
    lifetime.bind(lowerPrivate(prepared.artifacts), prepared);
    const byteOnly = await lifetime.prepare([original]);
    expect(byteOnly.artifacts[0]?.source).not.toBe(original.source);
    const privateRelocation = lowerPrivate(byteOnly.artifacts, byteOnly.workingDirectories);
    expect(() => lifetime.bind(privateRelocation, byteOnly)).toThrow('UNISSUED');
  } finally { await lifetime.close(); await rm(root, { recursive: true, force: true }); }
});


it('refuses unissued generation binding before token fields or publication, even with genuine fresh workload membership', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-generation-binding-')));
  const cleanOwner = await createLocalRuntimeOutputReuseLifetime(join(root, 'clean-placement'));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'retained-placement'), 'eligible-http-and-query', {
    maximumGenerations: 2, maximumStoredBytes: 131072, maximumPins: 2,
    inventory: { maximumEntries: 32, maximumBytes: 65536, maximumDepth: 4 },
  });
  let reads = 0;
  try {
    const original = await artifact(root, 'generation', 'alpha', 'export const value=1;');
    const workloads = lower(root, { artifacts: [original], workingDirectories: [], launchIdentities: [] });
    const forged = { get directory(): string { reads++; throw new Error('TOKEN_FIELDS_MUST_NOT_BE_READ'); },
      inventory: { digest: 'sha256:' + 'a'.repeat(64), logicalBytes: 0, directories: [], files: [] } };
    expect(() => cleanOwner.prepare([original], workloads, undefined, forged)).toThrow('OUTPUT_REUSE_UNISSUED');
    expect(() => owner.prepare([original], undefined, undefined, forged)).toThrow('OUTPUT_REUSE_UNISSUED');
    await expect(owner.prepare([original], workloads, undefined, forged)).rejects.toThrow('RETENTION_UNISSUED');
    expect(reads).toBe(0);
    expect(await readFile(original.source, 'utf8')).toBe('export const value=1;');
    // A failed generation binding does not disable the existing clean path.
    const clean = await owner.prepare([original], workloads);
    expect(clean.artifacts[0]?.source).not.toBe(original.source);
  } finally { await cleanOwner.close(); await owner.close(); await rm(root, { recursive: true, force: true }); }
});
