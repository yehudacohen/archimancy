// Real selected workflow lowering + real retained inventory/pin/binding.
// Only the joined compiler-completion receipt is inert. No source is evaluated,
// no toolchain is prepared and no listener/provider/application is started.
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { compileLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadRebinding } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { nativeWorkflowGatewayFixture } from '../../deployment-compiler/test/fixtures/native-workflow-gateway.js';
import { createLocalRuntimeOutputReuseLifetime, assertLocalRuntimeOutputReuseCurrent } from '../src/pipeline/local-runtime-output-reuse.js';

const writers = vi.hoisted(() => new WeakMap<object, string>());
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual,
    assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
      if (writers.get(value) !== directory) actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
    },
  };
});
const digest = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-composed-reuse-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', {
    maximumGenerations: 2, maximumStoredBytes: 131072, maximumPins: 2,
    inventory: { maximumEntries: 32, maximumBytes: 65536, maximumDepth: 8 },
  });
  const generations = owner.generations;
  if (!generations) throw Error('NEUTRAL_GENERATIONS_REQUIRED');
  const allocation = await generations.allocate('a'.repeat(64));
  const selected = nativeWorkflowGatewayFixture();
  const artifacts = [];
  for (const [index, artifact] of selected.artifacts.entries()) {
    const source = join(allocation.directory, 'neutral-' + index + '.mjs');
    const text = 'export const neutral=' + index + ';';
    await writeFile(source, text, { mode: 0o600, flag: 'wx' });
    // Deliberately omit the worker's optional predeclared resource token so
    // the real selected closure must augment its artifact metadata too.
    artifacts.push({ ...artifact, source, digest: digest(text),
      ...(artifact.frameworkCredentials ? { frameworkCredentials: artifact.frameworkCredentials.filter(credential => artifact.role !== 'workflow' || credential.kind !== 'local-resource') } : {}) });
  }
  const authoritySource = join(allocation.directory, 'neutral-authority.mjs'), authorityText = 'export const neutralAuthority=1;';
  await writeFile(authoritySource, authorityText, { mode: 0o600, flag: 'wx' });
  const input = { ...selected, artifacts, executable: process.execPath, cwd: allocation.directory,
    workflowGateway: { ...selected.workflowGateway,
      authority: { ...selected.workflowGateway.authority, source: authoritySource, digest: digest(authorityText) } } };
  const initial = compileLocalRuntimeWorkloadContributions(input);
  const writer = Object.freeze({ directory: allocation.directory }); writers.set(writer, allocation.directory);
  const generation = await generations.complete(allocation, writer);
  const prepared = await owner.prepare(artifacts, initial, input.graph, generation);
  const rebound = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: prepared.artifacts,
    artifactWorkingDirectories: prepared.workingDirectories });
  return { root, owner, input, initial, prepared, rebound,
    close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}

it('binds the full genuine composed closure while retaining original emission membership and byte pins', async () => {
  const f = await fixture();
  try {
    expect(f.prepared.artifacts).toHaveLength(2);
    expect(f.rebound.processes).toHaveLength(3);
    // Both predicates of the old one-to-one assumption are actually false.
    expect(f.prepared.artifacts.length === f.rebound.processes.length).toBe(false);
    const worker = f.rebound.processes.find(process => process.artifact.role === 'workflow');
    expect(worker?.artifact.frameworkCredentials).not.toEqual(f.prepared.artifacts[1]?.frameworkCredentials);
    expect(f.owner.retentionObservation()).toMatchObject({ completedGenerations: 1, activePins: 1, pinRefusals: 0 });
    expect(f.owner.rootReferenceObservation()).toMatchObject({ pendingPreparations: 1, boundRoots: 0 });
    f.owner.bind(f.rebound, f.prepared);
    expect(f.owner.rootReferenceObservation()).toMatchObject({ pendingPreparations: 0, boundRoots: 1 });
    await assertLocalRuntimeOutputReuseCurrent(f.rebound);
    // The same original Ready seam remains mandatory before a byte reference.
    await expect(f.owner.captureBaselineReference(f.rebound)).rejects.toThrow('UNISSUED');
    await f.owner.commitServingRoot(f.rebound, async () => {});
    const reference = await f.owner.captureBaselineReference(f.rebound);
    f.owner.releaseBaselineReference(reference);
  } finally { await f.close(); }
});

it('refuses a copied preparation, copied root, changed authority allocation and changed executable scope', async () => {
  const f = await fixture();
  try {
    expect(() => f.owner.bind(f.rebound, { ...f.prepared })).toThrow('UNISSUED');
    expect(() => f.owner.bind(structuredClone(f.rebound), f.prepared)).toThrow('UNISSUED');
    const changedAuthority = compileLocalRuntimeWorkloadContributions({ ...f.input, artifacts: f.prepared.artifacts,
      artifactWorkingDirectories: f.prepared.workingDirectories,
      workflowGateway: { ...f.input.workflowGateway, authority: { ...f.input.workflowGateway.authority, port: 24349 } } });
    expect(() => f.owner.bind(changedAuthority, f.prepared)).toThrow('UNISSUED');
    const changedCwd = compileLocalRuntimeWorkloadContributions({ ...f.input, artifacts: f.prepared.artifacts,
      artifactWorkingDirectories: f.prepared.workingDirectories, cwd: '/private/inert/foreign-cwd' });
    expect(() => f.owner.bind(changedCwd, f.prepared)).toThrow('UNISSUED');
    expect(f.owner.rootReferenceObservation()).toMatchObject({ pendingPreparations: 1, boundRoots: 0 });
  } finally { await f.close(); }
});

it('refuses changed emitted metadata, wrong final directory vector and original membership omission', async () => {
  const f = await fixture();
  try {
    const changed = compileLocalRuntimeWorkloadContributions({ ...f.input,
      artifacts: f.prepared.artifacts.map((artifact, index) => index ? artifact : { ...artifact, digest: digest('foreign') }),
      artifactWorkingDirectories: f.prepared.workingDirectories });
    expect(() => f.owner.bind(changed, f.prepared)).toThrow('UNISSUED');
    expect(() => f.owner.bind(f.rebound, f.prepared, [{ artifactId: 'foreign', cwd: f.root }])).toThrow('UNISSUED');
    expect(isIssuedLocalRuntimeWorkloadRebinding({ source: f.initial, rebound: f.rebound,
      sourceArtifacts: f.input.artifacts.slice(1), artifacts: f.prepared.artifacts,
      artifactWorkingDirectories: f.prepared.workingDirectories })).toBe(false);
    expect(f.owner.rootReferenceObservation()).toMatchObject({ pendingPreparations: 1, boundRoots: 0 });
  } finally { await f.close(); }
});

it('checks nominal origins before reading expected artifact or directory data', () => {
  let reads = 0;
  const source = new Proxy({}, { get() { reads++; throw Error('NEUTRAL_ROOT_MUST_NOT_BE_READ'); } });
  expect(isIssuedLocalRuntimeWorkloadRebinding({ source, rebound: {},
    get sourceArtifacts(): never { reads++; throw Error('NEUTRAL_VECTOR_MUST_NOT_BE_READ'); },
    get artifacts(): never { reads++; throw Error('NEUTRAL_VECTOR_MUST_NOT_BE_READ'); },
    get artifactWorkingDirectories(): never { reads++; throw Error('NEUTRAL_VECTOR_MUST_NOT_BE_READ'); },
  })).toBe(false);
  expect(reads).toBe(0);
});
